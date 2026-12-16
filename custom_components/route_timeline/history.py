"""Configured tracks and shared recorder history."""

from __future__ import annotations

import asyncio
from bisect import bisect_left, bisect_right
from datetime import UTC, date, timedelta
from math import ceil
from operator import itemgetter
from typing import TYPE_CHECKING, Final, NamedTuple, TypedDict

from homeassistant.components.recorder import get_instance, history
from homeassistant.components.recorder.db_schema import States, StatesMeta
from homeassistant.components.recorder.services import SERVICE_PURGE_ENTITIES_SCHEMA, SERVICE_PURGE_SCHEMA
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
from sqlalchemy import select

from .engine.day import Route, Samples, Visit, Zone, day, link
from .engine.timeline import MAX_GAP_S, Fix, Settings
from .vehicle import annotate

if TYPE_CHECKING:
    from collections.abc import Collection, Mapping
    from datetime import datetime


CHANGED: Final[str] = "route_timeline_changed"
Tracks = dict[str, dict[str, str]]
Snapshot = dict[str, list[Visit | Route]]


class ServiceCalled(TypedDict):
    domain: str
    service: str
    service_data: dict[str, str | int | bool | list[str]]


class Days:
    def __init__(self, hass: HomeAssistant, tracks: Tracks, settings: Mapping[str, Settings], vehicles: Tracks) -> None:
        self.hass = hass
        self.tracks = tracks
        # Read with the history but not watched: a battery ticks often, and the tracker reports when the car moves.
        self.vehicles = vehicles
        self.settings = settings
        self.cache: LRU[date, Snapshot] = LRU(62)
        self.context: tuple[date, str, tuple[Zone, ...]] | None = None
        self.lock = asyncio.Lock()
        self.revision = 0
        # Reports only touch nearby days, so a busy tracker must not keep older days from caching.
        self.day_revisions: LRU[date, int] = LRU(62)
        self.purged_before: datetime | None = None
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
            cached = self.cache.get(selected, {})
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
            cached = self.cache.get(selected, {})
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
        else:
            data = SERVICE_PURGE_ENTITIES_SCHEMA(event.data["service_data"])
            keep_days = data["keep_days"]
            purged = generate_filter(data["domains"], data["entity_id"], [], [], data["entity_globs"])
            if not any(map(purged, _sources(self.tracks) | _sources(self.vehicles))):
                return
        self.revision += 1
        self.cache.clear()
        # Recorder can requeue batches after a synchronization barrier and has no purge-complete event.
        cutoff = event.time_fired - timedelta(days=keep_days)
        self.purged_before = cutoff if self.purged_before is None else max(self.purged_before, cutoff)
        async_dispatcher_send(self.hass, CHANGED, "*")

    async def read(self, selected: list[date], entities: Collection[str] | None = None) -> dict[date, Snapshot]:
        # Rides are matched on every read, so a cached day picks up a car's day computed later. A car has vehicle
        # sensors or trips that default to driving.
        # Reports drop entities from the cached days on the event loop while the executor matches, so it gets copies.
        recorded = {when: dict(snapshot) for when, snapshot in (await self._recorded(selected, entities)).items()}
        cars = {entity for entity in self.tracks if self.vehicles.get(entity) or self.settings[entity].driving}
        # Matching dense tracks over a month takes too long for the event loop.
        defaulted = {entity for entity in self.tracks if self.settings[entity].default_activity}
        return await self.hass.async_add_executor_job(_linked, recorded, cars, defaulted)

    async def _recorded(self, selected: list[date], entities: Collection[str] | None) -> dict[date, Snapshot]:
        async with self.lock:
            zones = tuple(
                Zone(
                    name=state.name,
                    center=(state.attributes["longitude"], state.attributes["latitude"]),
                    radius=state.attributes["radius"],
                )
                for state in self.hass.states.async_all("zone")
                if not state.attributes.get("passive")
                and {"longitude", "latitude", "radius"} <= state.attributes.keys()
            )
            context = (dt_util.now().date(), self.hass.config.time_zone, zones)
            if self.context != context:
                self.cache.clear()
                self.context = context
            cached = {when: self.cache.get(when, {}).copy() for when in selected}
            # Entities only show their own track, so they skip computing every other tracker.
            asked = self.tracks.keys() if entities is None else entities
            missing = {when: [entity for entity in asked if entity not in cached[when]] for when in selected}
            wanted = {entity: self.tracks[entity] for entities in missing.values() for entity in entities}
            if not wanted:
                return cached
            versions = {when: (self.revision, self.day_revisions.get(when, 0)) for when in selected}
            recorder = get_instance(self.hass)
            await recorder.async_block_till_done()
            # A purge batch that does not finish requeues itself behind the barrier, so an empty queue means it is done.
            if self.purged_before is not None and not recorder.backlog:
                self.purged_before = None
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
            recorded = await recorder.async_add_executor_job(
                _history,
                self.hass,
                {entity: sensors | self.vehicles.get(entity, {}) for entity, sensors in wanted.items()},
                live,
                reports,
                (min(start for start, _ in windows.values()), max(end for _, end in windows.values())),
            )
            calculated = await self.hass.async_add_executor_job(self._calculate, recorded, zones, windows, missing)
            for when, result in calculated.items():
                cached[when].update(result)
                cached[when] = {entity: cached[when][entity] for entity in self.tracks if entity in cached[when]}
                if self._cacheable(when, context[0], versions[when]):
                    self.cache[when] = cached[when]
            return cached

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
        if version != (self.revision, self.day_revisions.get(selected, 0)):
            return False
        recorder = get_instance(self.hass)
        oldest = dt_util.start_of_local_day(selected).astimezone(UTC) - _PADDING
        # Nightly purges bypass service calls. Do not cache data that can expire before the next local midnight.
        tomorrow = dt_util.start_of_local_day(today + timedelta(days=1)).astimezone(UTC)
        retained = not recorder.auto_purge or oldest >= tomorrow - timedelta(days=recorder.keep_days)
        return retained and (self.purged_before is None or oldest > self.purged_before)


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


def _linked(recorded: dict[date, Snapshot], cars: set[str], defaulted: set[str]) -> dict[date, Snapshot]:
    return {when: link(snapshot, cars, defaulted=defaulted) for when, snapshot in recorded.items()}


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


async def remove_reports(hass: HomeAssistant) -> None:
    await Store[_Stored](hass, 1, _STORE).async_remove()


_STORE: Final[str] = "route_timeline.reports"
# Include a second fix on either side of a trip that straddles midnight to establish adjacent stops.
_PADDING: Final[timedelta] = timedelta(seconds=2 * MAX_GAP_S)
_REPORTED_STEP_S: Final[float] = MAX_GAP_S / 2

__all__ = [
    "CHANGED",
    "Days",
    "ServiceCalled",
    "Snapshot",
    "remove_reports",
]
