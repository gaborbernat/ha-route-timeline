"""Photos taken during a span of days, from the Immich libraries Home Assistant already connects to."""

from __future__ import annotations

import asyncio
import logging
import operator
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Final, NotRequired, TypedDict

import probatio as vol
from aiohttp import ClientError, ClientTimeout
from homeassistant.components import websocket_api
from homeassistant.components.http.auth import async_sign_path
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from yarl import URL

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

_LOGGER: Final[logging.Logger] = logging.getLogger(__name__)


@websocket_api.require_admin
@websocket_api.websocket_command({
    vol.Required("type"): "route_timeline/photos",
    vol.Required("start"): cv.datetime,
    vol.Required("end"): cv.datetime,
})
@websocket_api.async_response  # ty: ignore[invalid-argument-type]  # HA validates the message before dispatch.
async def photos(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: _Request) -> None:
    if not (entries := hass.config_entries.async_loaded_entries("immich")):
        connection.send_error(msg["id"], "not_found", "No Immich library is set up in Home Assistant")
        return
    # The card asks for whole UTC days around up to 30 local days.
    if not timedelta(0) < msg["end"] - msg["start"] <= timedelta(days=32):
        connection.send_error(msg["id"], "invalid_format", "A range spans up to 32 days")
        return
    # Each Immich entry signs in as one user, so every library adds that user's own photos.
    results = await asyncio.gather(
        *(_search(hass, entry, msg["start"], msg["end"]) for entry in entries), return_exceptions=True
    )
    failures = [result for result in results if isinstance(result, BaseException)]
    for failure in failures:
        if not isinstance(failure, ClientError | TimeoutError | KeyError | TypeError | ValueError):
            raise failure
    if len(failures) == len(entries):
        connection.send_error(msg["id"], "unknown_error", f"Immich did not answer: {failures[0]!r}")
        return
    found: dict[str, dict[str, str | float | bool]] = {}
    for entry, assets in zip(entries, results, strict=True):
        if isinstance(assets, BaseException):
            _LOGGER.warning("Immich library %s did not answer: %r", entry.title, assets)
            continue
        for asset in assets:
            found.setdefault(asset["id"], _photo(hass, connection, entry, asset))
    connection.send_result(msg["id"], {"photos": sorted(found.values(), key=operator.itemgetter("taken"))})


async def _search(hass: HomeAssistant, entry: ConfigEntry, start: datetime, end: datetime) -> list[_Asset]:
    session = async_get_clientsession(hass, entry.data["verify_ssl"])
    query = {
        "takenAfter": start.isoformat(),
        "takenBefore": end.isoformat(),
        "withExif": True,
        "order": "asc",
        # The timeline leaves out archived photos and the hidden video half of a live photo.
        "visibility": "timeline",
        "size": 1000,
    }
    assets: list[_Asset] = []
    page: int | None = 1
    # A month of heavy shooting still fits; past that the newest photos are left out, and the log says so.
    for _ in range(10):
        if page is None:
            break
        async with session.post(
            _server(entry) / "api/search/metadata",
            json=query | {"page": page},
            headers={"x-api-key": entry.data["api_key"]},
            timeout=ClientTimeout(total=30),
        ) as response:
            response.raise_for_status()
            found = (await response.json())["assets"]
        # Partners who share their timeline show up too; their own Immich entry adds them if Home Assistant has one.
        assets.extend(asset for asset in found["items"] if asset["ownerId"] == entry.unique_id)
        page = None if found.get("nextPage") is None else int(found["nextPage"])
    if page is not None:
        _LOGGER.warning(
            "Immich library %s has more photos between %s and %s than the card loads", entry.title, start, end
        )
    return assets


def _server(entry: ConfigEntry) -> URL:
    return URL.build(scheme="https" if entry.data["ssl"] else "http", host=entry.data["host"], port=entry.data["port"])


def _photo(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, entry: ConfigEntry, asset: _Asset
) -> dict[str, str | float | bool]:
    photo: dict[str, str | float | bool] = {
        "id": asset["id"],
        "taken": datetime.fromisoformat(asset["fileCreatedAt"]).timestamp(),
        "video": asset["type"] == "VIDEO",
        "link": str(_server(entry) / "photos" / asset["id"]),
        # Thumbnails come through the Immich integration's view, which needs a signed path in an image tag.
        "thumbnail": async_sign_path(
            hass,
            f"/immich/{entry.unique_id}/{asset['id']}/thumbnail/image/jpeg",
            timedelta(days=1),
            refresh_token_id=connection.refresh_token_id,
        ),
    }
    exif = asset.get("exifInfo", {})
    if (latitude := exif.get("latitude")) is not None and (longitude := exif.get("longitude")) is not None:
        photo |= {"latitude": latitude, "longitude": longitude}
    return photo


class _Asset(TypedDict):
    id: str
    type: str
    ownerId: str
    fileCreatedAt: str
    exifInfo: NotRequired[_Exif]


class _Exif(TypedDict, total=False):
    latitude: float | None
    longitude: float | None


class _Request(TypedDict):
    id: int
    start: datetime
    end: datetime


__all__ = [
    "photos",
]
