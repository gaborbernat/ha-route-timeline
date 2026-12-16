"""Configured tracks and shared recorder history."""

from __future__ import annotations

import asyncio
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, field
from datetime import UTC, date, timedelta
from functools import partial
from itertools import batched, groupby
from math import ceil
from operator import itemgetter
from typing import TYPE_CHECKING, Final, NamedTuple, TypedDict, TypeVar

from homeassistant.components.recorder import get_instance, history
from homeassistant.components.recorder.db_schema import RecorderRuns, States, StatesMeta
from homeassistant.components.recorder.models import process_timestamp
from homeassistant.components.recorder.services import SERVICE_PURGE_ENTITIES_SCHEMA, SERVICE_PURGE_SCHEMA
from homeassistant.components.recorder.tasks import SynchronizeTask
from homeassistant.components.recorder.util import session_scope
from homeassistant.const import EVENT_STATE_CHANGED
from homeassistant.core import Event, EventStateChangedData, EventStateReportedData, HomeAssistant, State, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.entityfilter import generate_filter
from homeassistant.helpers.event import (
    async_track_state_change_event,
    async_track_state_report_event,
)
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from lru import LRU
from sqlalchemy import func, or_, select

from .engine.day import Route, Samples, Visit, Zone, day, link, zone_name
from .engine.timeline import MAX_GAP_S, Fix, Settings
from .vehicle import annotate

if TYPE_CHECKING:
    from collections.abc import Collection, Iterator, Mapping
    from datetime import datetime

    from .archive import Archive, Archived
    from .engine.timeline import Changes


CHANGED: Final[str] = "route_timeline_changed"
Tracks = dict[str, dict[str, str]]
Snapshot = dict[str, list[Visit | Route]]


class ServiceCalled(TypedDict):
    domain: str
    service: str
    service_data: dict[str, str | int | bool | list[str]]


class Days:
    def __init__(
        self, hass: HomeAssistant, tracks: Tracks, settings: Mapping[str, Settings], vehicles: Tracks, archive: Archive
    ) -> None:
        self.hass = hass
        self.archive = archive
        self.tracks = tracks
        # Read with the history but not watched: a battery ticks often, and the tracker reports when the car moves.
        self.vehicles = vehicles
        self.settings = settings
        self.cache = _Cache()
        self.context: tuple[date, str, tuple[Zone, ...]] | None = None
        self.lock = asyncio.Lock()
        self.purges = _Purges()
        # Reports only touch nearby days, so a busy tracker must not keep older days from caching.
        self.day_revisions: LRU[date, int] = LRU(62)
        self.spans = _Spans(hass)
        sources = _sources(tracks)

        @callback
        def watched(data: EventStateChangedData) -> bool:
            return data["entity_id"] in sources or data["entity_id"].startswith("zone.")

        # Tracking the zone domain with async_track_state_change_filtered can deliver a new zone's first state twice,
        # depending on the order other state listeners subscribed in, so filter the bus directly.
        changes = hass.bus.async_listen(EVENT_STATE_CHANGED, self.changed, event_filter=watched)
        # A stationary tracker repeats its position without a state change, which only moves last_reported.
        reports = async_track_state_report_event(hass, list(tracks), self.reported)
        readings = async_track_state_change_event(hass, list(_sources(vehicles) - set(vehicles)), self.reading)

        def unsubscribe() -> None:
            changes()
            reports()
            readings()

        self.unsubscribe = unsubscribe

    @callback
    def changed(self, event: Event[EventStateChangedData]) -> None:
        if event.data["entity_id"].startswith("zone."):
            previous, current = event.data["old_state"], event.data["new_state"]
            fields = ("latitude", "longitude", "passive", "radius", "friendly_name")
            if (
                previous
                and current
                and all(previous.attributes.get(field) == current.attributes.get(field) for field in fields)
            ):
                return
            async_dispatcher_send(self.hass, CHANGED, "*")
            return
        self.reported(event)

    @callback
    def reported(self, event: Event[EventStateChangedData] | Event[EventStateReportedData]) -> None:
        source = event.data["entity_id"]
        timestamp = event.time_fired
        if source in self.tracks and (state := self.hass.states.get(source)):
            self.spans.record(source, state)
        for selected in _nearby(timestamp):
            self.day_revisions[selected] = self.day_revisions.get(selected, 0) + 1
            cached = self.cache.recorded.get(selected, {})
            for entity, sensors in self.tracks.items():
                if source == entity or source in sensors.values():
                    cached.pop(entity, None)
            async_dispatcher_send(self.hass, CHANGED, selected.isoformat())

    @callback
    def reading(self, event: Event[EventStateChangedData]) -> None:
        source = event.data["entity_id"]
        owners = [entity for entity, sensors in self.vehicles.items() if source in sensors.values()]
        # A parked car's battery ticks all day; only a reading right after it moved changes a drive the card shows.
        moved = any(
            (state := self.hass.states.get(owner)) and event.time_fired - state.last_updated <= timedelta(minutes=2)
            for owner in owners
        )
        for selected in _nearby(event.time_fired):
            self.day_revisions[selected] = self.day_revisions.get(selected, 0) + 1
            cached = self.cache.recorded.get(selected, {})
            for owner in owners:
                cached.pop(owner, None)
            if moved:
                async_dispatcher_send(self.hass, CHANGED, selected.isoformat())

    @callback
    def purge(self, event: Event[ServiceCalled]) -> None:
        if event.data["domain"] != "recorder" or event.data["service"] not in {"purge", "purge_entities"}:
            return
        # The event carries the caller's raw data, so apply the recorder's defaults and normalization.
        if event.data["service"] == "purge":
            data = SERVICE_PURGE_SCHEMA(event.data["service_data"])
            keep_days = data.get("keep_days", get_instance(self.hass).keep_days)
            forgotten = None
        else:
            data = SERVICE_PURGE_ENTITIES_SCHEMA(event.data["service_data"])
            keep_days = data["keep_days"]
            purged = generate_filter(data["domains"], data["entity_id"], [], [], data["entity_globs"])
            if not any(map(purged, _sources(self.tracks) | _sources(self.vehicles))):
                return
            forgotten = [entity for entity in self.tracks if purged(entity)]
        self.purges.count += 1
        self.cache.recorded.clear()
        # Recorder can requeue batches after a synchronization barrier and has no purge-complete event.
        cutoff = event.time_fired - timedelta(days=keep_days)
        self.purges.pending = cutoff if self.purges.pending is None else max(self.purges.pending, cutoff)
        self.hass.async_create_task(self._purged(event.context.user_id, cutoff, forgotten))
        async_dispatcher_send(self.hass, CHANGED, "*")

    async def _purged(self, user_id: str | None, cutoff: datetime, forgotten: list[str] | None) -> None:
        # The event fires before the recorder checks the caller, and only an admin may purge, so a refused call must
        # not touch the archive. A call without a user comes from an automation or a script. Home Assistant has no
        # event for a finished service call, so a call that fails later still counts.
        if user_id is not None and not ((user := await self.hass.auth.async_get_user(user_id)) and user.is_admin):
            return
        # Purging all history moves the cutoff from which archived days win. Purging a tracker's history removes its
        # archived days too, or the archive would show them again.
        if forgotten is None:
            await self.archive.purged(cutoff)
        elif forgotten:
            await self.archive.forget(forgotten, dt_util.as_local(cutoff).date())

    async def earliest(self) -> date | None:
        oldest = await get_instance(self.hass).async_add_executor_job(_oldest, self.hass, list(self.tracks))
        recorded = dt_util.as_local(dt_util.utc_from_timestamp(oldest)).date() if oldest is not None else None
        return min(filter(None, (recorded, await self.archive.earliest())), default=None)

    def imported(self, entity: str, samples: Samples, zones: tuple[Zone, ...]) -> dict[date, list[Visit | Route]]:
        # Runs in an executor: each local day sees only its padded window, as a recorded day does. Only days with fixes
        # are visited, so a stray timestamp decades away costs nothing, and nothing lands after today.
        times = [fix.time for fix in samples.fixes]
        padding = _PADDING.total_seconds()
        today = dt_util.now().date()
        result = {}
        index = 0
        while (
            index < len(times)
            and (selected := dt_util.as_local(dt_util.utc_from_timestamp(times[index])).date()) <= today
        ):
            start = dt_util.start_of_local_day(selected).timestamp()
            end = dt_util.start_of_local_day(selected + timedelta(days=1)).timestamp()
            window = Samples(
                fixes=samples.fixes[bisect_left(times, start - padding) : bisect_right(times, end + padding)],
                activities=_window(samples.activities, start - padding, end + padding),
                places=_window(samples.places, start - padding, end + padding),
            )
            if rows := day(window, self.settings[entity], zones, start, end):
                result[selected] = rows
            index = bisect_left(times, end)
        return result

    async def archive_finished(self) -> None:
        # Archive yesterday, the day the next purge starts on, and any older day whose history changed since its last
        # save. Each is read before the purge reaches it.
        today = dt_util.now().date()
        edge = today - timedelta(days=get_instance(self.hass).keep_days)
        revisions = dict(self.day_revisions)
        changed = {
            when
            for when, revision in revisions.items()
            if edge <= when < today and self.archive.saved.get(when) != revision
        }
        await self._archive(sorted({today - timedelta(days=1), edge} | changed), revisions, today)

    async def _archive(self, finished: list[date], revisions: dict[date, int], today: date) -> None:
        recorder = get_instance(self.hass)
        for batch in _batches(finished):
            version = self.purges.count
            recorded = await self._recorded(batch, None, keep=False)
            whole = await _finished(recorder.async_add_executor_job(_whole, self.hass, list(self.tracks), batch))
            # A purge since the read removed what it returned, and the archive must not bring it back.
            if self.purges.count == version:
                await self.archive.put(recorded, "recorder", whole)
                self.archive.saved.update({when: revisions[when] for when in batch if when in revisions})
        await self.archive.prune(today)
        await self.archive.ran(today)

    async def _recorded(
        self, selected: list[date], entities: Collection[str] | None, *, keep: bool
    ) -> dict[date, Snapshot]:
        async with self.lock:
            zones = self.zones()
            context = (dt_util.now().date(), self.hass.config.time_zone, zones)
            if self.context != context:
                self.cache.recorded.clear()
                self.context = context
            cached = {when: self.cache.recorded.get(when, {}).copy() for when in selected}
            # Entities only show their own track, so they skip computing every other tracker.
            asked = self.tracks.keys() if entities is None else entities
            missing = {when: [entity for entity in asked if entity not in cached[when]] for when in selected}
            wanted = {entity: self.tracks[entity] for entities in missing.values() for entity in entities}
            if not wanted:
                return cached
            versions = {when: (self.purges.count, self.day_revisions.get(when, 0)) for when in selected}
            recorder = get_instance(self.hass)
            await drained(self.hass)
            # A purge batch that does not finish requeues itself behind the barrier, so an empty queue means it is done.
            if self.purges.pending is not None and not recorder.backlog:
                self.purges.pending = None
            windows = {
                when: (
                    dt_util.start_of_local_day(when).astimezone(UTC),
                    dt_util.start_of_local_day(when + timedelta(days=1)).astimezone(UTC),
                )
                for when in selected
                if missing[when]
            }
            live = {entity: state for entity in _sources(wanted) if (state := self.hass.states.get(entity))}
            # The recorder writes last_reported to a row only when the next state change arrives.
            reports = [
                *self.spans.ended,
                *(
                    (entity, state.last_updated_timestamp, state.last_reported_timestamp)
                    for entity, state in live.items()
                ),
            ]
            recorded = await _finished(
                recorder.async_add_executor_job(
                    _history,
                    self.hass,
                    {entity: sensors | self.vehicles.get(entity, {}) for entity, sensors in wanted.items()},
                    live,
                    reports,
                    (min(start for start, _ in windows.values()), max(end for _, end in windows.values())),
                )
            )
            calculated = await self.hass.async_add_executor_job(self._calculate, recorded, zones, windows, missing)
            for when, result in calculated.items():
                cached[when].update(result)
                cached[when] = {entity: cached[when][entity] for entity in self.tracks if entity in cached[when]}
                if keep and self._cacheable(when, context[0], versions[when]):
                    self.cache.recorded[when] = cached[when]
            return cached

    def zones(self) -> tuple[Zone, ...]:
        return tuple(
            Zone(
                name=state.name,
                center=(state.attributes["longitude"], state.attributes["latitude"]),
                radius=state.attributes["radius"],
            )
            for state in self.hass.states.async_all("zone")
            if not state.attributes.get("passive") and {"longitude", "latitude", "radius"} <= state.attributes.keys()
        )

    def _calculate(
        self,
        recorded: _Recorded,
        zones: tuple[Zone, ...],
        windows: dict[date, tuple[datetime, datetime]],
        missing: dict[date, list[str]],
    ) -> dict[date, Snapshot]:
        # Each day sees only its own padded window, so a day reads the same whichever range fetched it.
        result: dict[date, Snapshot] = {}
        for selected, (start, end) in windows.items():
            tracks = {entity: self.tracks[entity] for entity in missing[selected]}
            samples = _samples(recorded, tracks, (start.timestamp(), end.timestamp()))
            result[selected] = {
                entity: annotate(
                    day(track, self.settings[entity], zones, start.timestamp(), end.timestamp()),
                    recorded.rows,
                    self.vehicles.get(entity, {}),
                )
                for entity, track in samples.items()
            }
        return result

    def _cacheable(self, selected: date, today: date, version: tuple[int, int]) -> bool:
        if version != (self.purges.count, self.day_revisions.get(selected, 0)):
            return False
        recorder = get_instance(self.hass)
        oldest = dt_util.start_of_local_day(selected).astimezone(UTC) - _PADDING
        # Nightly purges bypass service calls. Do not cache data that can expire before the next local midnight.
        tomorrow = dt_util.start_of_local_day(today + timedelta(days=1)).astimezone(UTC)
        retained = not recorder.auto_purge or oldest >= tomorrow - timedelta(days=recorder.keep_days)
        return retained and (self.purges.pending is None or oldest > self.purges.pending)

    async def catch_up(self) -> None:
        # A night Home Assistant was off saved neither its yesterday nor the day its purge started on, and the recorder
        # purges only while running, so those days are still there to save, oldest first.
        today = dt_util.now().date()
        if (last := self.archive.runs.last) == today:
            return
        keep = timedelta(days=get_instance(self.hass).keep_days)
        if last is None:
            missed = _days(today - keep, today)
        else:
            missed = _days(last + timedelta(days=1) - keep, today - keep + timedelta(days=1)) | _days(last, today)
        await self._archive(sorted(missed), dict(self.day_revisions), today)

    async def read(
        self, selected: list[date], entities: Collection[str] | None = None, *, keep: bool = True
    ) -> dict[date, Snapshot]:
        cars = {entity for entity in self.tracks if self.vehicles.get(entity) or self.settings[entity].driving}
        # A ride links a person's trip to a car's drive, so a person is computed with every car and a car with every
        # track, whatever the cache holds; otherwise a single tracker's answer would depend on what the card read.
        needed = None if entities is None or cars & set(entities) else {*entities, *cars}
        recorded = await self._recorded(selected, needed, keep=keep)
        # The recorder purges from its oldest day on, so a current archived copy wins from the purge cutoff back.
        cutoff = dt_util.now() - timedelta(days=get_instance(self.hass).keep_days)
        if self.archive.runs.purged is not None:
            cutoff = max(cutoff, self.archive.runs.purged)
        sources = {
            when: (self.archive.revision, dt_util.start_of_local_day(when) <= cutoff, recorded[when])
            for when in selected
        }
        wanted = {when: set(recorded[when]) if entities is None else set(entities) for when in selected}
        linked = {
            when: found.snapshot
            for when in selected
            if (found := self.cache.linked.get(when)) and found.fits(sources[when], wanted[when])
        }
        stale = {when: sources[when] for when in selected if when not in linked}
        result = await self._archived(stale)
        # Rides are matched on every read, so a cached day picks up a car's day computed later. A car has vehicle
        # sensors or trips that default to driving.
        # Reports drop entities from the cached days on the event loop while the executor matches, so it gets copies.
        copies = {when: dict(snapshot) for when, snapshot in result.items()}
        # Matching dense tracks over a month takes too long for the event loop.
        defaulted = {entity for entity in self.tracks if self.settings[entity].default_activity}
        for when, snapshot in (await self.hass.async_add_executor_job(_linked, copies, cars, defaulted)).items():
            linked[when] = snapshot
            revision, purged, kept = stale[when]
            # A person's rides come from every car, which every read links, but a car's riders come from every person.
            answers = frozenset(kept if kept.keys() == self.tracks.keys() else kept.keys() - cars)
            if keep:
                self.cache.linked[when] = _LinkedDay(
                    sources=(revision, purged, dict(kept)), answers=answers, snapshot=snapshot
                )
        if entities is None:
            return {when: linked[when] for when in selected}
        return {when: {entity: linked[when][entity] for entity in entities} for when in selected}

    async def _archived(self, sources: dict[date, tuple[int, bool, Snapshot]]) -> dict[date, Snapshot]:
        # A copy from other settings only fills a tracker the recorder has nothing for, as does an imported day.
        result = {when: recorded for when, (_, _, recorded) in sources.items()}
        zones = self.zones()
        fingerprints = self.archive.fingerprints
        for when, archived in (await self.archive.get(list(sources))).items():
            purged = sources[when][1]
            if kept := {
                entity: _restored(entry, zones, current=entry["fingerprint"] == fingerprints[entity])
                for entity, entry in archived.items()
                if entity in result[when]
                and (not result[when][entity] or (purged and entry["fingerprint"] == fingerprints[entity]))
            }:
                result[when] = {**result[when], **kept}
        return result


@dataclass(frozen=True, slots=True, kw_only=True)
class _Cache:
    recorded: LRU[date, Snapshot] = field(default_factory=partial(LRU, 62))
    # Linking a day costs far more than reading it from the cache, so a day keeps its linked snapshot along with what
    # it was linked from.
    linked: LRU[date, _LinkedDay] = field(default_factory=partial(LRU, 62))


@dataclass(slots=True, kw_only=True)
class _Purges:
    # Counts purges that touch a track, so a read overlapping one is neither cached nor archived.
    count: int = 0
    # The cutoff of purges the recorder may still be running.
    pending: datetime | None = None


# Report spans of the rows current at a restart, whose last_reported the recorder never writes.
class _Spans:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.store: Store[_Stored] = Store(hass, 1, _STORE)
        self.ended: list[tuple[str, float, float]] = []
        self.current: dict[str, tuple[float, float]] = {}
        self.dirty = False

    async def load(self) -> None:
        stored = await self.store.async_load() or _Stored(ended=[], current={})
        oldest = (dt_util.utcnow() - timedelta(days=get_instance(self.hass).keep_days) - _PADDING).timestamp()
        # The state current when Home Assistant stopped got a new row on start, so its report span ended there.
        ended = [*stored["ended"], *((entity, *span) for entity, span in stored["current"].items())]
        self.ended = [(entity, updated, last) for entity, updated, last in ended if last >= oldest]

    @callback
    def record(self, entity: str, state: State) -> None:
        self.current[entity] = state.last_updated_timestamp, state.last_reported_timestamp
        # Each delayed save pushes the write back, so trackers reporting more often than the delay would starve it.
        if not self.dirty:
            self.dirty = True
            self.store.async_delay_save(self.stored, 60)

    def stored(self) -> _Stored:
        self.dirty = False
        return _Stored(ended=self.ended, current=self.current)

    async def save(self) -> None:
        await self.store.async_save(self.stored())


class _Stored(TypedDict):
    ended: list[tuple[str, float, float]]
    current: dict[str, tuple[float, float]]


def _sources(tracks: Tracks) -> set[str]:
    entities = set(tracks)
    for sensors in tracks.values():
        entities.update(sensors.values())
    return entities


def _nearby(timestamp: datetime) -> list[date]:
    first = dt_util.as_local(timestamp - _PADDING).date()
    return [
        first + timedelta(days=offset)
        for offset in range((dt_util.as_local(timestamp + _PADDING).date() - first).days + 1)
    ]


def _oldest(hass: HomeAssistant, entities: list[str]) -> float | None:
    query = (
        select(func.min(States.last_updated_ts))
        .join(StatesMeta, States.metadata_id == StatesMeta.metadata_id)
        .where(StatesMeta.entity_id.in_(entities))
    )
    with session_scope(hass=hass, read_only=True) as session:
        return session.execute(query).scalar()


def _window(changes: Changes, start: float, end: float) -> Changes:
    # Keep the change in effect at the window start, as the recorder history does.
    first = max(bisect_right(changes, start, key=itemgetter(0)) - 1, 0)
    return changes[first : bisect_left(changes, end, key=itemgetter(0))]


def _batches(days: list[date]) -> Iterator[list[date]]:
    # A read covers the recorder from its first day to its last, so a gap between days starts a new read.
    for _, run in groupby(enumerate(days), lambda item: item[1].toordinal() - item[0]):
        yield from map(list, batched((when for _, when in run), 31))


async def _finished(query: asyncio.Future[_T]) -> _T:
    # Canceling a task leaves its query running on the recorder's thread. Waiting for it keeps unload and shutdown,
    # which wait for the canceled task, from going on while the query still reads the database.
    try:
        return await asyncio.shield(query)
    except asyncio.CancelledError:
        await asyncio.wait([query])
        raise


def _whole(hass: HomeAssistant, entities: list[str], selected: list[date]) -> dict[date, set[str]]:
    # The recorder held a tracker all day when it kept a state from before the day and recorded the whole day. A
    # restart leaves a short gap between runs. A crash does not show as one: the next start closes the crashed run.
    start = dt_util.start_of_local_day(selected[0])
    end = dt_util.start_of_local_day(selected[-1] + timedelta(days=1))
    firsts = (
        select(StatesMeta.entity_id, func.min(States.last_updated_ts))
        .join(StatesMeta, States.metadata_id == StatesMeta.metadata_id)
        .where(StatesMeta.entity_id.in_(entities))
        .group_by(StatesMeta.entity_id)
    )
    overlapping = (
        select(RecorderRuns.start, RecorderRuns.end, RecorderRuns.closed_incorrect)
        .where(RecorderRuns.start < end, or_(RecorderRuns.end.is_(None), RecorderRuns.end > start))
        .order_by(RecorderRuns.start)
    )
    with session_scope(hass=hass, read_only=True) as session:
        first = session.execute(firsts).tuples().all()
        runs = session.execute(overlapping).all()
    now = dt_util.utcnow()
    spans = [
        (process_timestamp(run.start), process_timestamp(run.start if run.closed_incorrect else run.end) or now)
        for run in runs
    ]
    result = {}
    for when in selected:
        day_start = dt_util.start_of_local_day(when)
        if _recorded_through(spans, day_start, dt_util.start_of_local_day(when + timedelta(days=1))):
            result[when] = {
                entity
                for entity, oldest in first
                if entity is not None and oldest is not None and oldest <= day_start.timestamp()
            }
    return result


def _recorded_through(spans: list[tuple[datetime, datetime]], start: datetime, end: datetime) -> bool:
    reached = start
    for begin, finish in spans:
        if begin - reached > _RESTART:
            return False
        reached = max(reached, finish)
        if reached >= end:
            return True
    return False


async def drained(hass: HomeAssistant) -> None:
    # The recorder's own async_block_till_done returns at once while its thread still handles the last item it took off
    # the queue, such as a state write or a purge batch. A task queued now runs only after that item.
    done = hass.loop.create_future()
    get_instance(hass).queue_task(SynchronizeTask(done))
    await done


def _history(
    hass: HomeAssistant,
    tracks: Tracks,
    live: dict[str, State],
    reports: list[tuple[str, float, float]],
    window: tuple[datetime, datetime],
) -> _Recorded:
    entities = _sources(tracks)
    lower, upper = window[0] - _PADDING, window[1] + _PADDING
    # The history API leaves out a row dated exactly at its start, which a wider window would include.
    start = lower - timedelta(microseconds=1)
    states = history.get_significant_states(hass, start, upper, list(entities), significant_changes_only=False)
    rows: dict[str, list[tuple[float, State]]] = {}
    for entity in entities:
        found = [row for row in states.get(entity, []) if isinstance(row, State)]
        if not found and (current := live.get(entity)) and current.last_updated < upper:
            found = [current]
        rows[entity] = [(max(row.last_updated, lower).timestamp(), row) for row in found]
    return _Recorded(rows=rows, reported=_reported(hass, tracks, reports, lower, upper))


class _Recorded(NamedTuple):
    # Rows keyed by their time within the fetched window, which is also their key in reported.
    rows: dict[str, list[tuple[float, State]]]
    reported: dict[tuple[str, float], float]


def _reported(
    hass: HomeAssistant, tracks: Tracks, reports: list[tuple[str, float, float]], lower: datetime, upper: datetime
) -> dict[tuple[str, float], float]:
    # The history API omits last_reported, so read it from the states table.
    rows = select(StatesMeta.entity_id, States.last_updated_ts, States.last_reported_ts).join(
        StatesMeta, States.metadata_id == StatesMeta.metadata_id
    )
    query = rows.where(
        StatesMeta.entity_id.in_(tracks),
        States.last_updated_ts > lower.timestamp(),
        States.last_updated_ts < upper.timestamp(),
        States.last_reported_ts.is_not(None),
    )
    with session_scope(hass=hass, read_only=True) as session:
        found = [*reports, *session.execute(query)]
        for entity in tracks:
            before = rows.where(StatesMeta.entity_id == entity, States.last_updated_ts <= lower.timestamp())
            found.extend(session.execute(before.order_by(States.last_updated_ts.desc()).limit(1)))
    # The history API dates the state current at the window start to the window start. Each source only ever learns
    # a later report, so the latest one wins.
    reported: dict[tuple[str, float], float] = {}
    for entity, updated, last in found:
        if entity in tracks and last:
            key = entity, max(updated, lower.timestamp())
            reported[key] = max(last, reported.get(key, last))
    return reported


def _samples(recorded: _Recorded, tracks: Tracks, window: tuple[float, float]) -> dict[str, Samples]:
    lower, upper = window[0] - _PADDING.total_seconds(), window[1] + _PADDING.total_seconds()
    latitude_limit, longitude_limit = 90, 180

    # Match a fetch of this window alone: the row current at its start counts from its start.
    def rows(entity: str) -> list[tuple[float, float, State]]:
        found = recorded.rows.get(entity, [])
        first = bisect_right(found, lower, key=itemgetter(0))
        inside = found[first : bisect_left(found, upper, key=itemgetter(0))]
        return [
            *((key, lower, row) for key, row in found[max(first - 1, 0) : first]),
            *((key, key, row) for key, row in inside),
        ]

    def changes(entity: str) -> list[tuple[float, str]]:
        return [(updated, row.state) for _, updated, row in rows(entity)]

    result = {}
    for entity, sensors in tracks.items():
        fixes = []
        for key, updated, row in rows(entity):
            if row.state in {"unknown", "unavailable"}:
                continue
            until = min(recorded.reported.get((entity, key), updated), upper)
            if key <= lower and until <= updated:
                continue
            lat = row.attributes.get("latitude")
            lon = row.attributes.get("longitude")
            accuracy = row.attributes.get("gps_accuracy") or 0
            if (
                isinstance(lat, int | float)
                and isinstance(lon, int | float)
                and isinstance(accuracy, int | float)
                and -latitude_limit <= lat <= latitude_limit
                and -longitude_limit <= lon <= longitude_limit
            ):
                fixes.extend(Fix(time=time, position=(lon, lat), accuracy=accuracy) for time in _span(updated, until))
        result[entity] = Samples(
            fixes=fixes,
            activities=changes(sensors.get("activity", "")),
            places=changes(sensors.get("places", "")),
        )
    return result


def _span(start: float, end: float) -> list[float]:
    # Repeated identical reports keep the tracker in place until the last of them. Fill the span densely enough that
    # the engine does not read it as a gap in the data.
    steps = ceil((end - start) / _REPORTED_STEP_S)
    return [start + (end - start) * step / steps for step in range(steps + 1)] if steps else [start]


def _days(first: date, end: date) -> set[date]:
    return {first + timedelta(days=offset) for offset in range((end - first).days)}


def _linked(recorded: dict[date, Snapshot], cars: set[str], defaulted: set[str]) -> dict[date, Snapshot]:
    return {when: link(snapshot, cars, defaulted=defaulted) for when, snapshot in recorded.items()}


@dataclass(frozen=True, slots=True, kw_only=True)
class _LinkedDay:
    sources: tuple[int, bool, Snapshot]
    answers: frozenset[str]
    snapshot: Snapshot

    def fits(self, sources: tuple[int, bool, Snapshot], wanted: set[str]) -> bool:
        # The cache drops an entity the moment its history changes, so unchanged inputs are the same objects.
        revision, purged, recorded = sources
        return (
            (revision, purged) == self.sources[:2]
            and wanted <= self.answers
            and all(recorded.get(entity) is rows for entity, rows in self.sources[2].items())
        )


def _restored(entry: Archived, zones: tuple[Zone, ...], *, current: bool) -> list[Visit | Route]:
    # Zones can move, change name or appear after a day was archived, so stops match the current ones.
    rows: list[Visit | Route] = []
    for row in entry["rows"]:
        shown = row.copy()
        if "path" not in shown:
            shown["zone"] = zone_name(shown["center"], zones)
        if not current:
            shown["archived"] = "stale"
        rows.append(shown)
    return rows


_T = TypeVar("_T")


async def remove_reports(hass: HomeAssistant) -> None:
    await Store[_Stored](hass, 1, _STORE).async_remove()


_STORE: Final[str] = "route_timeline.reports"
# Include a second fix on either side of a trip that straddles midnight to establish adjacent stops.
_PADDING: Final[timedelta] = timedelta(seconds=2 * MAX_GAP_S)
# Longer than a restart or an update takes, shorter than a morning Home Assistant was down.
_RESTART: Final[timedelta] = timedelta(minutes=15)
_REPORTED_STEP_S: Final[float] = MAX_GAP_S / 2

__all__ = [
    "CHANGED",
    "Days",
    "ServiceCalled",
    "Snapshot",
    "drained",
    "remove_reports",
]
