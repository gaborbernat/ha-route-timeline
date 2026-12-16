"""Diagnostics without coordinates, zone names or addresses, since users attach them to public issues."""

from __future__ import annotations

from dataclasses import asdict
from typing import TYPE_CHECKING, Any, TypedDict

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.components.recorder import get_instance
from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import STATE_HOME, STATE_NOT_HOME, STATE_UNAVAILABLE, STATE_UNKNOWN

from .repairs import watched

if TYPE_CHECKING:
    from datetime import date

    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant, State


# Home Assistant loads the platform's handler by name.
async def async_get_config_entry_diagnostics(  # ruff: ignore[unused-async]  # simplint: ignore[unexported-public-name, unused-definition]  # Loaded by name.
    hass: HomeAssistant, entry: ConfigEntry
) -> dict[str, Any]:  # simplint: ignore[imprecise-annotation]  # Diagnostics may hold any JSON-encodable value.
    recorder = get_instance(hass)
    result: dict[str, Any] = {  # simplint: ignore[imprecise-annotation]  # Diagnostics may hold any JSON value.
        "settings": dict(entry.data),
        "tracks": [
            {"type": track.subentry_type, "title": track.title, "data": dict(track.data)}
            for track in entry.subentries.values()
        ],
        "recorder": {"keep_days": recorder.keep_days, "auto_purge": recorder.auto_purge},
        "states": {
            entity: _state(state) if (state := hass.states.get(entity)) else None
            for entity in watched(hass, entry.subentries.values())
        },
    }
    # A failed or disabled entry has no runtime data, and its diagnostics help most then.
    if entry.state is ConfigEntryState.LOADED:
        runtime = entry.runtime_data
        days = runtime.days
        result["cached_days"] = len(days.cache.recorded)
        # Sensor entity ids show what a Tesla tracker's detection found; months and sizes show how full the archive is.
        result["vehicle_sensors"] = days.vehicles
        result["archive"] = {
            "last_run": _iso(days.archive.runs.last),
            "purged": _iso(days.archive.runs.purged),
            "pending_purge": _iso(days.purges.pending),
            "months": len(days.archive.sizes),
            "bytes": dict(sorted(days.archive.sizes.items())),
        }
        result["today"] = {
            # The diagnostics encoder writes a date as an object, so the day goes in as text.
            entity: async_redact_data({**asdict(summary), "day": summary.day.isoformat()}, {"zone", "place"})
            for entity, summary in (runtime.today.data or {}).items()
        }
    return result


def _state(state: State) -> _StateInfo:
    # A tracker's state names the zone it is in, and a place sensor's state is an address.
    if state.state in {STATE_HOME, STATE_NOT_HOME, STATE_UNAVAILABLE, STATE_UNKNOWN}:
        shown = state.state
    elif state.domain in {"device_tracker", "person"}:
        shown = "zone"
    else:
        shown = "set"
    return _StateInfo(
        domain=state.domain,
        state=shown,
        attributes=sorted(state.attributes),
        gps_accuracy=state.attributes.get("gps_accuracy"),
        source_type=state.attributes.get("source_type"),
        last_changed=state.last_changed.isoformat(),
        last_updated=state.last_updated.isoformat(),
    )


class _StateInfo(TypedDict):
    domain: str
    state: str
    attributes: list[str]
    gps_accuracy: Any  # simplint: ignore[imprecise-annotation]  # Copied from an integration's attribute as is.
    source_type: Any  # simplint: ignore[imprecise-annotation]  # Copied from an integration's attribute as is.
    last_changed: str
    last_updated: str


def _iso(value: date | None) -> str | None:
    return None if value is None else value.isoformat()


__all__ = []
