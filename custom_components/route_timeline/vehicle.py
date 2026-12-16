"""Battery use on a vehicle's trips and charging at its stops."""

from __future__ import annotations

import math
from bisect import bisect_right
from operator import itemgetter
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, TypeIs

from homeassistant.const import PERCENTAGE, UnitOfEnergy, UnitOfLength
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.util.unit_conversion import DistanceConverter, EnergyConverter

from .engine.day import Route, Visit

if TYPE_CHECKING:
    from collections.abc import Callable, Sequence

    from homeassistant.core import HomeAssistant, State

    _Rows = list[tuple[float, State]]
    _Reader = Callable[[State], float | None]

SENSORS: Final[tuple[str, ...]] = ("energy", "battery", "odometer", "charging", "charge_added")


def detect(hass: HomeAssistant, tracker: str) -> dict[str, str]:
    registry = er.async_get(hass)
    if (entry := registry.async_get(tracker)) is None or entry.device_id is None:
        return {}
    if entry.platform not in {"teslemetry", "tesla_fleet", "tessie"}:
        return {}
    # Teslemetry ships energy and odometer disabled; once enabled they record under the same entity id, so keep them.
    siblings = er.async_entries_for_device(registry, entry.device_id, include_disabled_entities=True)
    present = {sibling.translation_key: sibling.entity_id for sibling in siblings if sibling.domain == "sensor"}
    # A reading two sensors provide takes the first in a fixed order, not the registry's, since the archive fingerprint
    # covers the chosen sensors and re-adding the integration must not mark every archived day stale.
    return {
        reading: present[key]
        for reading, keys in _READINGS.items()
        if (key := next((key for key in keys if key in present), None)) is not None
    }


def annotate(segments: Sequence[Visit | Route], rows: dict[str, _Rows], sensors: dict[str, str]) -> list[Visit | Route]:
    readings = {name: rows.get(entity, []) for name, entity in sensors.items()}
    if not readings:
        return list(segments)
    return [_charge(segment, readings) if _stop(segment) else _drive(segment, readings) for segment in segments]


def _charge(visit: Visit, readings: dict[str, _Rows]) -> Visit:
    charging = _charging_s(readings.get("charging", []), visit["start"], visit["end"])
    if not charging:
        return visit
    charge = _Charge(**visit, charging_s=charging)
    if (added := _added(readings.get("charge_added", []), visit["start"], visit["end"])) is not None:
        charge["charged_kwh"] = added
    elif (energy := _change(readings.get("energy", []), visit["start"], visit["end"], _kwh)) is not None:
        charge["charged_kwh"] = max(0.0, energy[1] - energy[0])
    if (battery := _change(readings.get("battery", []), visit["start"], visit["end"], _percent)) is not None:
        charge["battery"] = battery
    return charge


def _charging_s(rows: _Rows, start: float, end: float) -> float:
    total = 0.0
    for index in range(max(bisect_right(rows, start, key=itemgetter(0)) - 1, 0), len(rows)):
        since, state = rows[index]
        if since >= end:
            break
        until = rows[index + 1][0] if index + 1 < len(rows) else end
        # Tesla, Renault and a charging binary sensor name the state differently.
        if state.state in {"charging", "starting", "charge_in_progress", "on"}:
            total += max(0.0, min(until, end) - max(since, start))
    return total


class _Charge(Visit, total=False):
    charged_kwh: float
    battery: tuple[float, float]
    charging_s: float


def _added(rows: _Rows, start: float, end: float) -> float | None:
    # Tesla counts energy per charging session and restarts at zero, so add up the rises reported during the stay.
    inside = [
        value
        for _, state in rows[bisect_right(rows, start, key=itemgetter(0)) : bisect_right(rows, end, key=itemgetter(0))]
        if (value := _kwh(state)) is not None
    ]
    if not inside:
        return None
    total, previous = 0.0, _value(rows, start, _kwh) or 0.0
    for value in inside:
        total += value - previous if value >= previous else value
        previous = value
    return total


def _value(rows: _Rows, when: float, read: _Reader) -> float | None:
    for _, state in reversed(rows[: bisect_right(rows, when, key=itemgetter(0))]):
        if (value := read(state)) is not None:
            return value
    return None


def _change(rows: _Rows, start: float, end: float, read: _Reader) -> tuple[float, float] | None:
    # A sensor that did not change during the segment holds a stale reading, which would show as no change; an
    # attribute update or an unreadable state does not count as a change either.
    inside = rows[bisect_right(rows, start, key=itemgetter(0)) : bisect_right(rows, end, key=itemgetter(0))]
    if not any(state.last_changed_timestamp > start and read(state) is not None for _, state in inside):
        return None
    before, after = _value(rows, start, read), _value(rows, end, read)
    return None if before is None or after is None else (before, after)


def _kwh(state: State) -> float | None:
    return _converted(state, EnergyConverter, UnitOfEnergy.KILO_WATT_HOUR)


def _converted(state: State, converter: type[EnergyConverter | DistanceConverter], unit: str) -> float | None:
    if (value := _number(state)) is None:
        return None
    try:
        return converter.convert(value, state.attributes.get("unit_of_measurement"), unit)
    except HomeAssistantError:
        return None


def _number(state: State) -> float | None:
    try:
        value = float(state.state)
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _percent(state: State) -> float | None:
    return _number(state) if state.attributes.get("unit_of_measurement", PERCENTAGE) == PERCENTAGE else None


def _stop(segment: Visit | Route) -> TypeIs[Visit]:
    return "center" in segment


def _drive(route: Route, readings: dict[str, _Rows]) -> Route:
    drive = _Drive(**route)
    # Battery and odometer readings arrive shortly after the car parks, so look a minute past the trip's end.
    end = route["end"] + 60
    if (energy := _change(readings.get("energy", []), route["start"], end, _kwh)) is not None and energy[0] >= energy[
        1
    ]:
        drive["energy_kwh"] = energy[0] - energy[1]
    if (battery := _change(readings.get("battery", []), route["start"], end, _percent)) is not None:
        drive["battery"] = battery
    if (odometer := _change(readings.get("odometer", []), route["start"], end, _metres)) is not None:
        drive["odometer_m"] = odometer[1] - odometer[0]
    return drive


class _Drive(Route, total=False):
    energy_kwh: float
    battery: tuple[float, float]
    odometer_m: float


def _metres(state: State) -> float | None:
    return _converted(state, DistanceConverter, UnitOfLength.METERS)


# Translation keys of the vehicle sensors the Tesla integrations create, by the reading they provide, preferred first:
# Teslemetry and Tesla Fleet create both battery levels, and the usable one is what the car can drive on.
_READINGS: Final[MappingProxyType[str, tuple[str, ...]]] = MappingProxyType({
    "battery": ("charge_state_usable_battery_level", "charge_state_battery_level"),
    "charge_added": ("charge_state_charge_energy_added",),
    "charging": ("charge_state_charging_state",),
    "energy": ("energy_remaining", "charge_state_energy_remaining"),
    "odometer": ("vehicle_state_odometer",),
})

__all__ = [
    "SENSORS",
    "annotate",
    "detect",
]
