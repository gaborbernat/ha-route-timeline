"""Trip and stay events of each exposed track."""

from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.components.event import EventEntity
from homeassistant.core import callback

from .track import TrackEntity

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .live import Today


# Home Assistant loads and awaits the platform setup by name.
async def async_setup_entry(  # ruff: ignore[unused-async]  # simplint: ignore[unexported-public-name, unused-definition]
    _hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    runtime = entry.runtime_data
    for track in runtime.exposed:
        async_add_entities([_Movement(runtime.today, track)], config_subentry_id=track.subentry_id)


class _Movement(TrackEntity, EventEntity):
    _attr_event_types = ["trip_ended", "stay_started"]  # ruff: ignore[mutable-class-default]  # Home Assistant reads it as a class attribute.

    def __init__(self, today: Today, track: ConfigSubentry) -> None:
        super().__init__(today, track, "movement")
        # Only changes seen while running are events, not what happened before a restart.
        self.previous = today.data[self.track]

    @callback
    def _handle_coordinator_update(self) -> None:
        current = self.coordinator.data[self.track]
        previous, self.previous = self.previous, current
        trip = current.trip
        new_trip = trip is not None and (previous.trip is None or trip.start >= previous.trip.end)
        if new_trip:
            self._trigger_event(
                "trip_ended",
                {
                    "start": trip.start.isoformat(),
                    "end": trip.end.isoformat(),
                    "distance_km": round(trip.distance_km, 2),
                    "activity": trip.activity,
                },
            )
            # The entity keeps only its latest event, so each one needs its own state write.
            self.async_write_ha_state()
        if (stay := current.stay) is not None and (new_trip or previous.stay is None):
            self._trigger_event(
                "stay_started", {"start": stay.start.isoformat(), "zone": stay.zone, "place": stay.place}
            )
        self.async_write_ha_state()


__all__ = []
