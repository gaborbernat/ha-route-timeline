"""Configured tracks and shared recorder history."""

import asyncio
from datetime import UTC, date, timedelta
from typing import TYPE_CHECKING, Final, TypedDict

import probatio as vol
from homeassistant.components import websocket_api
from homeassistant.components.recorder import get_instance, history
from homeassistant.core import State, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util
from lru import LRU

from .day import Route, Samples, Visit, Zone, day
from .timeline import Fix, Settings

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from homeassistant.core import Event, EventStateChangedData, HomeAssistant
    from homeassistant.helpers.typing import ConfigType

_DOMAIN: Final[str] = "route_timeline"
CONFIG_SCHEMA: Final[vol.Schema] = vol.Schema(
    {
        _DOMAIN: {
            vol.Required("tracks"): vol.All(
                vol.Length(min=1),
                {cv.entity_id: {vol.Optional("activity"): cv.entity_id, vol.Optional("places"): cv.entity_id}},
            ),
            vol.Optional("radius_m", default=75): vol.All(vol.Coerce(float), vol.Range(min=10)),
            vol.Optional("minimum_minutes", default=10): vol.All(vol.Coerce(float), vol.Range(min=1)),
            vol.Optional("activity_minutes", default=dict): {str: vol.All(vol.Coerce(float), vol.Range(min=1))},
            vol.Optional("accuracy_m", default=100): cv.positive_int,
            vol.Optional("speed_kmh", default=300): cv.positive_int,
        }
    },
    extra=vol.ALLOW_EXTRA,
)

type Tracks = dict[str, dict[str, str]]
type Snapshot = dict[str, list[Visit | Route]]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:  # ruff: ignore[unused-async]  # HA awaits the setup hook.
    options = config[_DOMAIN]
    tracks: Tracks = options["tracks"]
    settings = Settings(
        radius_m=options["radius_m"],
        minimum_s=options["minimum_minutes"] * 60,
        activity_minimum_s={key: value * 60 for key, value in options["activity_minutes"].items()},
        accuracy_m=options["accuracy_m"],
        speed_kmh=options["speed_kmh"],
    )
    cache = _Days(hass, tracks, settings)
    entities = set(tracks)
    for sensors in tracks.values():
        entities.update(sensors.values())
    async_track_state_change_event(hass, entities, cache.changed)

    @websocket_api.require_admin
    @websocket_api.websocket_command({vol.Required("type"): "route_timeline/day", vol.Required("date"): cv.date})
    @websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
    async def fetch(_hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _Request) -> None:
        connection.send_result(msg["id"], await cache.read(msg["date"]))

    @websocket_api.require_admin
    @websocket_api.websocket_command({vol.Required("type"): "route_timeline/subscribe"})
    @callback
    def subscribe(_hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, int]) -> None:
        request_id = msg["id"]

        def notify(changed: str) -> None:
            connection.send_event(request_id, changed)

        cache.listeners.add(notify)
        connection.subscriptions[request_id] = lambda: cache.listeners.discard(notify)
        connection.send_result(request_id)

    websocket_api.async_register_command(hass, fetch)
    websocket_api.async_register_command(hass, subscribe)
    return True


class _Days:
    def __init__(self, hass: HomeAssistant, tracks: Tracks, settings: Settings) -> None:
        self.hass = hass
        self.tracks = tracks
        self.settings = settings
        self.listeners: set[Callable[[str], None]] = set()
        self.cache: LRU[date, Snapshot] = LRU(62)
        self.lock = asyncio.Lock()
        self.revision = 0

    @callback
    def changed(self, event: Event[EventStateChangedData]) -> None:
        self.revision += 1
        timestamp = event.time_fired
        for selected in {dt_util.as_local(timestamp + offset).date() for offset in (-_PADDING, _PADDING)}:
            self.cache.pop(selected, None)
            for notify in self.listeners:
                notify(selected.isoformat())

    async def read(self, selected: date) -> Snapshot:
        async with self.lock:
            if selected in self.cache:
                return self.cache[selected]
            version = self.revision
            recorder = get_instance(self.hass)
            await recorder.async_block_till_done()
            start = dt_util.start_of_local_day(selected).astimezone(UTC)
            end = dt_util.start_of_local_day(selected + timedelta(days=1)).astimezone(UTC)
            samples = await recorder.async_add_executor_job(_history, self.hass, self.tracks, start, end)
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
            result = await self.hass.async_add_executor_job(
                self._calculate, samples, zones, start.timestamp(), end.timestamp()
            )
            if version == self.revision:
                self.cache[selected] = result
            return result

    def _calculate(self, samples: dict[str, Samples], zones: list[Zone], start: float, end: float) -> Snapshot:
        return {entity: day(track, self.settings, zones, start, end) for entity, track in samples.items()}


def _history(hass: HomeAssistant, tracks: Tracks, start: datetime, end: datetime) -> dict[str, Samples]:
    entities = set(tracks)
    for sensors in tracks.values():
        entities.update(sensors.values())
    lower = start - _PADDING
    latitude_limit, longitude_limit = 90, 180
    states = history.get_significant_states(hass, lower, end + _PADDING, list(entities), significant_changes_only=False)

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
                fixes.append(Fix(time=row.last_updated.timestamp(), position=(lon, lat), accuracy=accuracy))
        result[entity] = Samples(
            fixes=fixes, activities=changes(sensors.get("activity", "")), places=changes(sensors.get("places", ""))
        )
    return result


class _Request(TypedDict):
    id: int
    date: date


_PADDING: Final[timedelta] = timedelta(hours=6)


__all__ = [
    "CONFIG_SCHEMA",
    "async_setup",
]
