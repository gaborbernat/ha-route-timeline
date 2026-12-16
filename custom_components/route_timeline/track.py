"""Entities that belong to one exposed track."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .live import Today

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigSubentry


class TrackEntity(CoordinatorEntity[Today]):
    _attr_has_entity_name = True

    def __init__(self, today: Today, track: ConfigSubentry, key: str) -> None:
        super().__init__(today)
        self.track = track.data["entity"]
        self._attr_translation_key = key
        self._attr_unique_id = f"{track.subentry_id}_{key}"
        # The tracker's own name reads better than its entity id in front of every entity name. The registry knows it
        # before the tracker's integration has set a state, so a restart keeps the same name.
        name = track.title
        if (state := today.hass.states.get(self.track)) is not None:
            name = state.name
        if (registered := er.async_get(today.hass).async_get(self.track)) is not None:
            name = registered.name or registered.original_name or name
        self._attr_device_info = DeviceInfo(
            identifiers={("route_timeline", track.subentry_id)}, name=name, entry_type=DeviceEntryType.SERVICE
        )


__all__ = [
    "TrackEntity",
]
