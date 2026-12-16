"""Home Assistant lifecycle and administrator websocket commands."""

from __future__ import annotations

from dataclasses import replace
from datetime import date, timedelta
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, TypedDict

import probatio as vol
from homeassistant.components import frontend, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry, ConfigSubentry
from homeassistant.const import EVENT_CALL_SERVICE, Platform
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.dispatcher import async_dispatcher_connect, async_dispatcher_send
from homeassistant.helpers.event import async_track_time_change
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import Store
from homeassistant.loader import async_get_integration
from homeassistant.util import dt as dt_util

from .action import register_actions
from .archive import BUDGET_MB, YEARS, Archive, remove_archive
from .config_flow import TRACK, subentry
from .engine.timeline import Settings
from .frequent import Frequent
from .history import CHANGED, Days, remove_reports
from .live import DAY, Runtime, Today, loaded
from .photos import photos
from .repairs import clear_issues, watch_tracks
from .vehicle import SENSORS, detect

if TYPE_CHECKING:
    from datetime import datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

    from .engine.day import Route, Visit
    from .history import Snapshot

RouteTimelineEntry = ConfigEntry[Runtime]


async def async_setup(hass: HomeAssistant, _config: ConfigType) -> bool:
    www = Path(__file__).parent / "www"
    # Vite names chunks by content hash, so only the entry module needs revalidation.
    await hass.http.async_register_static_paths([
        StaticPathConfig("/route_timeline/assets", str(www / "assets"), cache_headers=True),
        StaticPathConfig("/route_timeline", str(www), cache_headers=False),
    ])
    websocket_api.async_register_command(hass, _subscribe)
    websocket_api.async_register_command(hass, _fetch)
    websocket_api.async_register_command(hass, _fetch_range)
    websocket_api.async_register_command(hass, photos)
    websocket_api.async_register_command(hass, _summarize)
    register_actions(hass)
    websocket_api.async_register_command(hass, _bounds)
    websocket_api.async_register_command(hass, _places)
    return True


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "route_timeline/subscribe"})
@callback
def _subscribe(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, int]) -> None:
    request_id = msg["id"]
    if loaded(hass) is None:
        connection.send_error(request_id, "not_loaded", "Route Timeline is not configured")
        return

    @callback
    def notify(changed: str) -> None:
        connection.send_event(request_id, changed)

    connection.subscriptions[request_id] = async_dispatcher_connect(hass, CHANGED, notify)
    connection.send_result(request_id)


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "route_timeline/bounds"})
@websocket_api.async_response
async def _bounds(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, int]) -> None:
    if (days := loaded(hass)) is None:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return
    earliest = await days.earliest()
    connection.send_result(msg["id"], {"earliest": earliest.isoformat() if earliest else None})


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "route_timeline/places"})
@websocket_api.async_response
async def _places(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, int]) -> None:
    entries: list[RouteTimelineEntry] = hass.config_entries.async_loaded_entries("route_timeline")
    if not entries:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return
    connection.send_result(msg["id"], await entries[0].runtime_data.frequent.read())


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/day",
    vol.Required("date"): DAY,
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def _fetch(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _Request) -> None:
    if (days := loaded(hass)) is None:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return
    connection.send_result(msg["id"], (await days.read([msg["date"]]))[msg["date"]])


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/days",
    vol.Required("start"): DAY,
    vol.Required("end"): DAY,
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def _fetch_range(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _RangeRequest) -> None:
    # The card shows at most 30 days, and each day holds every tracker's history.
    if (snapshots := await _read_range(hass, connection, msg, 31)) is not None:
        connection.send_result(msg["id"], {day.isoformat(): snapshot for day, snapshot in snapshots.items()})


async def _read_range(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _RangeRequest, longest: int
) -> dict[date, Snapshot] | None:
    if (days := loaded(hass)) is None:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return None
    count = (msg["end"] - msg["start"]).days + 1
    if not 1 <= count <= longest:
        connection.send_error(msg["id"], "invalid_format", f"A range spans 1 to {longest} days")
        return None
    return await days.read([msg["start"] + timedelta(days=offset) for offset in range(count)])


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/summary",
    vol.Required("start"): DAY,
    vol.Required("end"): DAY,
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def _summarize(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _RangeRequest) -> None:
    # A month view spans six weeks; it needs each day's totals, not its paths, and none for days still to come.
    if msg["start"] > (today := dt_util.now().date()):
        connection.send_result(msg["id"], {})
        return
    msg["end"] = min(msg["end"], today)
    if (snapshots := await _read_range(hass, connection, msg, 42)) is not None:
        connection.send_result(
            msg["id"],
            {
                day.isoformat(): {entity: _totals(segments) for entity, segments in snapshot.items()}
                for day, snapshot in snapshots.items()
            },
        )


def _totals(segments: list[Visit | Route]) -> _Totals:
    totals = _Totals(distance_m=0, trips=0, stays=0)
    for segment in segments:
        if "center" in segment:
            totals["stays"] += 1
        else:
            totals["trips"] += 1
            totals["distance_m"] += segment["distance_m"]
    return totals


class _Totals(TypedDict):
    distance_m: float
    trips: int
    stays: int


class _Request(TypedDict):
    id: int
    date: date


class _RangeRequest(TypedDict):
    id: int
    start: date
    end: date


async def async_migrate_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    # Home Assistant only migrates older entries, and version 1 is the only older one.
    # Keep the original settings, since an older release cannot read the migrated entry.
    await Store[dict[str, object]](hass, 1, _V1_BACKUP).async_save(dict(entry.data))
    tracks = entry.data["tracks"]
    hass.config_entries.async_update_entry(
        entry, data={key: value for key, value in entry.data.items() if key != "tracks"}, version=2
    )
    for track in tracks:
        data = subentry(track)
        hass.config_entries.async_add_subentry(
            entry,
            ConfigSubentry(
                data=MappingProxyType(data["data"]),
                subentry_type=data["subentry_type"],
                title=data["title"],
                unique_id=data["unique_id"],
            ),
        )
    return True


async def async_setup_entry(
    hass: HomeAssistant,
    entry: RouteTimelineEntry,
) -> bool:
    # Earlier versions raised an issue when the card asked past the recorder's retention; the archive keeps those days
    # now, so an issue left from them has nothing to fix.
    ir.async_delete_issue(hass, "route_timeline", "short_retention")
    data = entry.data
    tracked = [track for track in entry.subentries.values() if track.subentry_type == TRACK]
    subentries = [track.data for track in tracked]
    tracks = {
        track["entity"]: {key: track[key] for key in ("activity", "places") if track.get(key)} for track in subentries
    }
    # Sensors a track sets explicitly win over the ones found on a Tesla tracker's device.
    vehicles = {
        track["entity"]: detect(hass, track["entity"]) | {key: track[key] for key in SENSORS if track.get(key)}
        for track in subentries
    }
    defaults = Settings(
        radius_m=data["radius_m"],
        minimum_s=data["minimum_minutes"] * 60,
        activity_minimum_s={row["name"]: float(row["minutes"]) * 60 for row in data.get("activity_minutes", [])},
        accuracy_m=data["accuracy_m"],
        speed_kmh=data["speed_kmh"],
    )
    settings = {
        track["entity"]: replace(
            defaults,
            radius_m=track.get("radius_m", defaults.radius_m),
            minimum_s=track["minimum_minutes"] * 60 if "minimum_minutes" in track else defaults.minimum_s,
            default_activity=track.get("default_activity") or None,
        )
        for track in subentries
    }
    archive = Archive(
        hass,
        entry.options.get("archive_years", YEARS),
        entry.options.get("archive_mb", BUDGET_MB),
        settings,
        {entity: tracks[entity] | vehicles[entity] for entity in tracks},
    )
    await archive.load()
    await archive.track(tracks)
    days = Days(hass, tracks, settings, vehicles, archive)
    # Places cluster every tracker's stops together, so they share the entry's stay radius.
    frequent = Frequent(hass, entry, days, defaults.radius_m)
    try:
        await _start(hass, entry, days, tracked, frequent)
    except BaseException:
        # A retried or failed setup builds a new Days, so this one must stop listening.
        days.unsubscribe()
        raise
    return True


async def _start(
    hass: HomeAssistant, entry: RouteTimelineEntry, days: Days, subentries: list[ConfigSubentry], frequent: Frequent
) -> None:
    await days.spans.load()
    exposed = [track for track in subentries if track.data.get("expose")]
    today = Today(hass, entry, days, [track.data["entity"] for track in exposed])
    if exposed:
        await today.async_config_entry_first_refresh()
    # Turning a track's sensors off, or deleting the track, takes its device and entities with it.
    registry = dr.async_get(hass)
    shown = {track.subentry_id for track in exposed}
    for device in dr.async_entries_for_config_entry(registry, entry.entry_id):
        for subentry_id in device.config_entries_subentries[entry.entry_id] - shown:
            registry.async_update_device(
                device.id, remove_config_entry_id=entry.entry_id, remove_config_subentry_id=subentry_id
            )
    entry.runtime_data = Runtime(days=days, today=today, exposed=exposed, frequent=frequent)

    @callback
    def nightly(_now: datetime) -> None:
        # Unloading the entry cancels a run still in progress.
        entry.async_create_background_task(hass, days.archive_finished(), "route_timeline nightly archive")

    @callback
    def started(_hass: HomeAssistant) -> None:
        entry.async_create_background_task(hass, days.catch_up(), "route_timeline archive catch-up")

    # Catch up on nights Home Assistant was off once it runs, so the catch-up does not slow the start.
    entry.async_on_unload(async_at_started(hass, started))
    # Every night before the recorder purge, so each day is archived before the purge reaches it.
    entry.async_on_unload(async_track_time_change(hass, nightly, hour=3, minute=17, second=0))
    # Adding, editing or removing a track changes the entry, and a reload applies it.
    entry.async_on_unload(entry.add_update_listener(_reload))
    entry.async_on_unload(hass.bus.async_listen(EVENT_CALL_SERVICE, days.purge))
    entry.async_on_unload(async_dispatcher_connect(hass, CHANGED, frequent.changed))
    async_dispatcher_send(hass, CHANGED, "*")
    # Browsers keep the old module after an upgrade unless its URL changes.
    module = f"/route_timeline/route-timeline-card.js?v={(await async_get_integration(hass, entry.domain)).version}"
    frontend.add_extra_js_url(hass, module)
    entry.async_on_unload(lambda: frontend.remove_extra_js_url(hass, module))
    await hass.config_entries.async_forward_entry_setups(entry, _PLATFORMS)
    entry.async_on_unload(watch_tracks(hass, subentries))


async def _reload(hass: HomeAssistant, entry: RouteTimelineEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(
    hass: HomeAssistant,
    entry: RouteTimelineEntry,
) -> bool:
    if not await hass.config_entries.async_unload_platforms(entry, _PLATFORMS):
        return False
    days = entry.runtime_data.days
    # Stop listening first, so no report schedules a write after the final save or the removal.
    days.unsubscribe()
    await days.spans.save()
    # Disabling the integration leaves nothing to repair; a reload keeps the issues, and with them any the user ignored.
    if entry.disabled_by is not None:
        clear_issues(hass)
    return True


async def async_remove_entry(hass: HomeAssistant, _entry: ConfigEntry) -> None:
    await remove_reports(hass)
    await Store[dict[str, object]](hass, 1, _V1_BACKUP).async_remove()
    clear_issues(hass)
    await remove_archive(hass)


_V1_BACKUP: Final[str] = "route_timeline.v1_entry"
_PLATFORMS: Final[list[Platform]] = [Platform.EVENT, Platform.SENSOR]

__all__ = [
    "RouteTimelineEntry",
    "async_migrate_entry",
    "async_remove_entry",
    "async_setup",
    "async_setup_entry",
    "async_unload_entry",
]
