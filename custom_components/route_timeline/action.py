"""The administrator action that returns stays and trips for a date range."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from typing import TYPE_CHECKING

import probatio as vol
from homeassistant.core import SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.service import async_register_admin_service
from homeassistant.util import dt as dt_util

from .live import DAY, is_route, loaded

if TYPE_CHECKING:
    from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse
    from homeassistant.util.json import JsonObjectType

    from .engine.day import Route, Visit


def register_actions(hass: HomeAssistant) -> None:
    async_register_admin_service(
        hass,
        "route_timeline",
        "get_timeline",
        _get_timeline,
        vol.Schema({
            vol.Required("start"): DAY,
            vol.Optional("end"): DAY,
            vol.Optional("entity_id"): cv.entity_ids,
        }),
        supports_response=SupportsResponse.ONLY,
    )


async def _get_timeline(call: ServiceCall) -> ServiceResponse:
    if (days := loaded(call.hass)) is None:
        raise ServiceValidationError(translation_domain="route_timeline", translation_key="not_loaded")
    start: date = call.data["start"]
    end: date = call.data.get("end", start)
    longest = 31
    if not 0 <= (end - start).days < longest:
        raise ServiceValidationError(
            translation_domain="route_timeline",
            translation_key="invalid_range",
            translation_placeholders={"days": str(longest)},
        )
    tracks = call.data.get("entity_id", list(days.tracks))
    if unknown := sorted(set(tracks) - days.tracks.keys()):
        raise ServiceValidationError(
            translation_domain="route_timeline",
            translation_key="unknown_track",
            translation_placeholders={"entities": ", ".join(unknown)},
        )
    snapshot = await days.read([start + timedelta(days=offset) for offset in range((end - start).days + 1)], tracks)
    return {
        "days": [
            {
                "date": selected.isoformat(),
                "tracks": {entity: [_item(item) for item in items[entity]] for entity in tracks},
            }
            for selected, items in snapshot.items()
        ]
    }


def _item(item: Visit | Route) -> JsonObjectType:
    # Paths are large, so trips carry their distance and stays their center.
    if is_route(item):
        return {
            "type": "trip",
            "start": _time(item["start"]),
            "end": _time(item["end"]),
            "zone": None,
            "place": None,
            "latitude": None,
            "longitude": None,
            "distance_km": round(item["distance_m"] / 1000, 3),
            "activity": item["activity"],
        }
    longitude, latitude = item["center"]
    return {
        "type": "stay",
        "start": _time(item["start"]),
        "end": _time(item["end"]),
        "zone": item["zone"],
        "place": item["place"],
        "latitude": latitude,
        "longitude": longitude,
        "distance_km": None,
        "activity": None,
    }


def _time(timestamp: float) -> str:
    return dt_util.as_local(datetime.fromtimestamp(timestamp, UTC)).isoformat()


__all__ = [
    "register_actions",
]
