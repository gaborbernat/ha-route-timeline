"""Home Assistant lifecycle and administrator websocket commands."""

from __future__ import annotations

from datetime import date, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Final, TypedDict

import probatio as vol
from homeassistant.components import frontend, websocket_api
from homeassistant.components.http import StaticPathConfig
from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect, async_dispatcher_send
from homeassistant.loader import async_get_integration
from homeassistant.util.hass_dict import HassKey

from .engine.timeline import Settings
from .history import CHANGED, Days, remove_reports

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.typing import ConfigType

_DAYS: Final[HassKey[Days]] = HassKey("route_timeline")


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
    return True


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "route_timeline/subscribe"})
@callback
def _subscribe(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, int]) -> None:
    request_id = msg["id"]
    if _DAYS not in hass.data:
        connection.send_error(request_id, "not_loaded", "Route Timeline is not configured")
        return

    @callback
    def notify(changed: str) -> None:
        connection.send_event(request_id, changed)

    connection.subscriptions[request_id] = async_dispatcher_connect(hass, CHANGED, notify)
    connection.send_result(request_id)


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/day",
    vol.Required("date"): vol.All(cv.date, vol.Range(min=date(2, 1, 1), max=date(9998, 12, 31))),
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def _fetch(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _Request) -> None:
    if (days := hass.data.get(_DAYS)) is None:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return
    connection.send_result(msg["id"], (await days.read([msg["date"]]))[msg["date"]])


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/days",
    vol.Required("start"): vol.All(cv.date, vol.Range(min=date(2, 1, 1), max=date(9998, 12, 31))),
    vol.Required("end"): vol.All(cv.date, vol.Range(min=date(2, 1, 1), max=date(9998, 12, 31))),
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def _fetch_range(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _RangeRequest) -> None:
    if (days := hass.data.get(_DAYS)) is None:
        connection.send_error(msg["id"], "not_loaded", "Route Timeline is not configured")
        return
    count = (msg["end"] - msg["start"]).days + 1
    # The card shows at most 30 days, and each day holds every tracker's history.
    longest = 31
    if not 1 <= count <= longest:
        connection.send_error(msg["id"], "invalid_format", f"A range spans 1 to {longest} days")
        return
    snapshots = await days.read([msg["start"] + timedelta(days=offset) for offset in range(count)])
    connection.send_result(msg["id"], {day.isoformat(): snapshot for day, snapshot in snapshots.items()})


class _Request(TypedDict):
    id: int
    date: date


class _RangeRequest(TypedDict):
    id: int
    start: date
    end: date


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
) -> bool:
    data = entry.data
    tracks = {row["entity"]: {key: value for key, value in row.items() if key != "entity"} for row in data["tracks"]}
    settings = Settings(
        radius_m=data["radius_m"],
        minimum_s=data["minimum_minutes"] * 60,
        activity_minimum_s={row["name"]: float(row["minutes"]) * 60 for row in data.get("activity_minutes", [])},
        accuracy_m=data["accuracy_m"],
        speed_kmh=data["speed_kmh"],
    )
    days = hass.data[_DAYS] = Days(hass, tracks, settings)
    await days.spans.load()
    entry.async_on_unload(hass.bus.async_listen(EVENT_CALL_SERVICE, days.purge))
    async_dispatcher_send(hass, CHANGED, "*")
    # Browsers keep the old module after an upgrade unless its URL changes.
    module = f"/route_timeline/route-timeline-card.js?v={(await async_get_integration(hass, entry.domain)).version}"
    frontend.add_extra_js_url(hass, module)
    entry.async_on_unload(lambda: frontend.remove_extra_js_url(hass, module))
    return True


async def async_unload_entry(
    hass: HomeAssistant,
    _entry: ConfigEntry,
) -> bool:
    days = hass.data.pop(_DAYS)
    # Stop listening first, so no report schedules a write after the final save or the removal.
    days.unsubscribe()
    await days.spans.save()
    return True


async def async_remove_entry(hass: HomeAssistant, _entry: ConfigEntry) -> None:
    await remove_reports(hass)


__all__ = [
    "async_remove_entry",
    "async_setup",
    "async_setup_entry",
    "async_unload_entry",
]
