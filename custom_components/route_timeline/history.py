"""Configured tracks and shared recorder history."""

from __future__ import annotations

import asyncio
from datetime import UTC, date, timedelta
from typing import TYPE_CHECKING, Final, TypedDict

from homeassistant.components.recorder import get_instance, history
from homeassistant.components.recorder.db_schema import States, StatesMeta
from homeassistant.components.recorder.services import SERVICE_PURGE_ENTITIES_SCHEMA, SERVICE_PURGE_SCHEMA
from homeassistant.components.recorder.util import session_scope
from homeassistant.core import Event, EventStateChangedData, EventStateReportedData, HomeAssistant, State, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.entityfilter import generate_filter
from homeassistant.helpers.event import (
    TrackStates,
    async_track_state_change_filtered,
    async_track_state_report_event,
)
from homeassistant.util import dt as dt_util
from lru import LRU
from sqlalchemy import select

from .engine.day import Route, Samples, Visit, Zone, day
from .engine.timeline import MAX_GAP_S, Fix, Settings

if TYPE_CHECKING:
    from datetime import datetime


CHANGED: Final[str] = "route_timeline_changed"
Tracks = dict[str, dict[str, str]]
Snapshot = dict[str, list[Visit | Route]]


class ServiceCalled(TypedDict):
    domain: str
    service: str
    service_data: dict[str, str | int | bool | list[str]]


class Days:
    def __init__(self, hass: HomeAssistant, tracks: Tracks, settings: Settings) -> None:
        self.hass = hass
        self.tracks = tracks
        self.settings = settings
        self.cache: LRU[date, Snapshot] = LRU(62)
        self.context: tuple[date, str, tuple[Zone, ...]] | None = None
        self.lock = asyncio.Lock()
        self.revision = 0
        # Reports only touch nearby days, so a busy tracker must not keep older days from caching.
        self.day_revisions: LRU[date, int] = LRU(62)
        self.purged_before: datetime | None = None
        changes = async_track_state_change_filtered(
            hass, TrackStates(all_states=False, entities=_sources(tracks), domains={"zone"}), self.changed
        ).async_remove
        # A stationary tracker repeats its position without a state change, which only moves last_reported.
        reports = async_track_state_report_event(hass, list(tracks), self.reported)

        def unsubscribe() -> None:
            changes()
            reports()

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
        first = dt_util.as_local(timestamp - _PADDING).date()
        for offset in range((dt_util.as_local(timestamp + _PADDING).date() - first).days + 1):
            selected = first + timedelta(days=offset)
            self.day_revisions[selected] = self.day_revisions.get(selected, 0) + 1
            cached = self.cache.get(selected, {})
            for entity, sensors in self.tracks.items():
                if source == entity or source in sensors.values():
                    cached.pop(entity, None)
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
            if not any(map(purged, _sources(self.tracks))):
                return
        self.revision += 1
        self.cache.clear()
        # Recorder can requeue batches after a synchronization barrier and has no purge-complete event.
        cutoff = event.time_fired - timedelta(days=keep_days)
        self.purged_before = cutoff if self.purged_before is None else max(self.purged_before, cutoff)
        async_dispatcher_send(self.hass, CHANGED, "*")

    async def read(self, selected: date) -> Snapshot:
        async with self.lock:
            zones = [
                Zone(
                    name=state.name,
                    center=(state.attributes["longitude"], state.attributes["latitude"]),
                    radius=state.attributes["radius"],
                )
                for state in self.hass.states.async_all("zone")
                if not state.attributes.get("passive")
                and {"longitude", "latitude", "radius"} <= state.attributes.keys()
            ]
            context = (dt_util.now().date(), self.hass.config.time_zone, tuple(zones))
            if self.context != context:
                self.cache.clear()
                self.context = context
            cached = self.cache.get(selected, {}).copy()
            missing = {entity: sensors for entity, sensors in self.tracks.items() if entity not in cached}
            if not missing:
                return cached
            version = self.revision, self.day_revisions.get(selected, 0)
            recorder = get_instance(self.hass)
            await recorder.async_block_till_done()
            start = dt_util.start_of_local_day(selected).astimezone(UTC)
            end = dt_util.start_of_local_day(selected + timedelta(days=1)).astimezone(UTC)
            live = {entity: state for entity in missing if (state := self.hass.states.get(entity))}
            samples = await recorder.async_add_executor_job(_history, self.hass, missing, live, start, end)
            result = await self.hass.async_add_executor_job(
                self._calculate, samples, zones, start.timestamp(), end.timestamp()
            )
            cached.update(result)
            result = {entity: cached[entity] for entity in self.tracks}
            # Nightly purges bypass service calls. Do not cache data that can expire before the next local midnight.
            tomorrow = dt_util.start_of_local_day(context[0] + timedelta(days=1)).astimezone(UTC)
            oldest = start - _PADDING
            retained = not recorder.auto_purge or oldest >= tomorrow - timedelta(days=recorder.keep_days)
            current = self.revision, self.day_revisions.get(selected, 0)
            if retained and version == current and (self.purged_before is None or oldest > self.purged_before):
                self.cache[selected] = result
            return result

    def _calculate(self, samples: dict[str, Samples], zones: list[Zone], start: float, end: float) -> Snapshot:
        return {entity: day(track, self.settings, zones, start, end) for entity, track in samples.items()}


def _sources(tracks: Tracks) -> set[str]:
    entities = set(tracks)
    for sensors in tracks.values():
        entities.update(sensors.values())
    return entities


def _history(
    hass: HomeAssistant, tracks: Tracks, live: dict[str, State], start: datetime, end: datetime
) -> dict[str, Samples]:
    entities = _sources(tracks)
    lower = start - _PADDING
    upper = end + _PADDING
    latitude_limit, longitude_limit = 90, 180
    states = history.get_significant_states(hass, lower, upper, list(entities), significant_changes_only=False)
    # The history API omits last_reported, so read it from the states table.
    query = (
        select(StatesMeta.entity_id, States.last_updated_ts, States.last_reported_ts)
        .join(StatesMeta, States.metadata_id == StatesMeta.metadata_id)
        .where(
            StatesMeta.entity_id.in_(tracks),
            States.last_updated_ts > lower.timestamp(),
            States.last_updated_ts < upper.timestamp(),
            States.last_reported_ts.is_not(None),
        )
    )
    with session_scope(hass=hass, read_only=True) as session:
        reported = {(entity, updated): last for entity, updated, last in session.execute(query)}
    # The recorder writes last_reported to a row only when the next state change arrives.
    for entity, state in live.items():
        reported[entity, state.last_updated_timestamp] = state.last_reported_timestamp

    def changes(entity: str) -> list[tuple[float, str]]:
        return [(row.last_updated.timestamp(), row.state) for row in states.get(entity, []) if isinstance(row, State)]

    result = {}
    for entity, sensors in tracks.items():
        fixes = []
        for row in states.get(entity, []):
            if not isinstance(row, State) or row.last_updated <= lower or row.state in {"unknown", "unavailable"}:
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
                updated = row.last_updated.timestamp()
                fixes.append(Fix(time=updated, position=(lon, lat), accuracy=accuracy))
                # Repeated identical reports keep the tracker at this position until the last of them.
                if updated < (until := min(reported.get((entity, updated), updated), upper.timestamp())):
                    fixes.append(Fix(time=until, position=(lon, lat), accuracy=accuracy))
        result[entity] = Samples(
            fixes=fixes, activities=changes(sensors.get("activity", "")), places=changes(sensors.get("places", ""))
        )
    return result


# Include a second fix on either side of a trip that straddles midnight to establish adjacent stops.
_PADDING: Final[timedelta] = timedelta(seconds=2 * MAX_GAP_S)

__all__ = [
    "CHANGED",
    "Days",
    "ServiceCalled",
    "Snapshot",
]
