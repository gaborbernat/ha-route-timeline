"""Photos taken during a day, from the Immich library Home Assistant already connects to."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import TYPE_CHECKING, NotRequired, TypedDict

import probatio as vol
from aiohttp import ClientError
from homeassistant.components import websocket_api
from homeassistant.components.http.auth import async_sign_path
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from yarl import URL

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant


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
    if not timedelta(0) < msg["end"] - msg["start"] <= timedelta(days=31):
        connection.send_error(msg["id"], "invalid_format", "A range spans up to 31 days")
        return
    # The Immich integration reads one user's library, so the first library is the one Home Assistant shows too.
    entry = entries[0]
    try:
        assets = await _search(hass, entry, msg["start"], msg["end"])
    except ClientError as error:
        connection.send_error(msg["id"], "unknown_error", f"Immich did not answer: {error}")
        return
    # Thumbnails come through the Immich integration's view, which needs a signed path in an image tag.
    expires = timedelta(days=1)
    connection.send_result(
        msg["id"],
        {
            "link": str(_server(entry)),
            "photos": [
                _photo(asset)
                | {
                    "thumbnail": async_sign_path(
                        hass,
                        f"/immich/{entry.unique_id}/{asset['id']}/thumbnail/image/jpeg",
                        expires,
                        refresh_token_id=connection.refresh_token_id,
                    )
                }
                for asset in assets
            ],
        },
    )


async def _search(hass: HomeAssistant, entry: ConfigEntry, start: datetime, end: datetime) -> list[_Asset]:
    session = async_get_clientsession(hass, entry.data["verify_ssl"])
    query = {
        "takenAfter": start.isoformat(),
        "takenBefore": end.isoformat(),
        "withExif": True,
        "order": "asc",
        "size": 250,
    }
    assets: list[_Asset] = []
    page: int | None = 1
    # Enough for a long day of shooting while keeping one reply small; the card shows at most 20 photos per row.
    for _ in range(4):
        if page is None:
            break
        async with session.post(
            _server(entry) / "api/search/metadata",
            json=query | {"page": page},
            headers={"x-api-key": entry.data["api_key"]},
        ) as response:
            response.raise_for_status()
            found = (await response.json())["assets"]
        assets.extend(found["items"])
        page = None if found.get("nextPage") is None else int(found["nextPage"])
    return assets


def _server(entry: ConfigEntry) -> URL:
    return URL.build(scheme="https" if entry.data["ssl"] else "http", host=entry.data["host"], port=entry.data["port"])


def _photo(asset: _Asset) -> dict[str, str | float | bool]:
    photo: dict[str, str | float | bool] = {
        "id": asset["id"],
        "taken": datetime.fromisoformat(asset["fileCreatedAt"]).timestamp(),
        "video": asset["type"] == "VIDEO",
    }
    exif = asset.get("exifInfo", {})
    if (latitude := exif.get("latitude")) is not None and (longitude := exif.get("longitude")) is not None:
        photo |= {"latitude": latitude, "longitude": longitude}
    return photo


class _Asset(TypedDict):
    id: str
    type: str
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
