from __future__ import annotations

from datetime import timedelta
from types import MappingProxyType
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator

    _Row = dict[str, float | str | list[float] | list[list[float]] | None]

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("recorder_mock", "enable_custom_integrations"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]
_CAR: Final[str] = "device_tracker.car_location"
_SENSORS: Final[MappingProxyType[str, tuple[str, str | None]]] = MappingProxyType({
    "energy_remaining": ("sensor.car_energy", "kWh"),
    "charge_state_battery_level": ("sensor.car_battery", "%"),
    "vehicle_state_odometer": ("sensor.car_odometer", "mi"),
    "charge_state_charging_state": ("sensor.car_charging", None),
    "charge_state_charge_energy_added": ("sensor.car_added", "Wh"),
})


async def test_detected_tesla_sensors(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client)
    await drive(hass, freezer)
    charged, trip, _, last = await timeline(client)
    readings = {key: value for key, value in charged.items() if key in {"charged_kwh", "battery", "charging_s"}}
    assert readings == {"charged_kwh": 15, "battery": [50, 70], "charging_s": 3600}
    assert {key: trip.get(key) for key in ("energy_kwh", "battery", "odometer_m")} == {
        "energy_kwh": 1.5,
        "battery": [70, 68],
        "odometer_m": pytest.approx(2414.016),
    }
    assert not {"energy_kwh", "battery", "odometer_m"} & last.keys()


def register_tesla(hass: HomeAssistant, keys: frozenset[str], platform: str = "teslemetry") -> None:
    entry = MockConfigEntry(domain=platform)
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, identifiers={(platform, "vin")})
    registry = er.async_get(hass)
    siblings = {"location": _CAR, "charge_state_charging_time": "sensor.car_time"} | {
        key: entity for key, (entity, _) in _SENSORS.items() if key in keys
    }
    for key, entity in siblings.items():
        domain, name = entity.split(".")
        registry.async_get_or_create(
            domain, platform, key, device_id=device.id, translation_key=key, suggested_object_id=name
        )


async def configure(hass: HomeAssistant, hass_ws_client: WebSocketGenerator, *others: str) -> MockHAClientWebSocket:
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    tracks = [{"entity": entity} for entity in (_CAR, *others)]
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {"tracks": tracks})
    await hass.async_block_till_done()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    # Connect before the test moves the clock, which would expire the access token.
    return await hass_ws_client(hass)


async def drive(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    report(hass, charging="charging", battery=50, energy=35, added=0, odometer=100)
    park(hass, freezer, (2, 1), 30)
    report(hass, battery=60, energy=42, added=7500)
    park(hass, freezer, (2, 1), 30)
    hass.states.async_set(_CAR, "home", {"longitude": 2, "latitude": 1})
    report(hass, charging="complete", battery=70, energy=49, added=15000)
    freezer.tick(300)
    hass.states.async_set(_CAR, "away", {"longitude": 2, "latitude": 1.01})
    freezer.tick(150)
    report(hass, battery=68, energy=47.5)
    freezer.tick(150)
    report(hass, odometer=101.5)
    park(hass, freezer, (2, 1.02), 20)
    freezer.tick(300)
    hass.states.async_set(_CAR, "away", {"longitude": 2, "latitude": 1.03})
    await hass.async_block_till_done()


def report(hass: HomeAssistant, **values: float | str) -> None:
    units = dict(_SENSORS.values())
    for name, value in values.items():
        entity = f"sensor.car_{name}"
        hass.states.async_set(entity, str(value), {"unit_of_measurement": units[entity]} if units[entity] else {})


def park(hass: HomeAssistant, freezer: FrozenDateTimeFactory, position: tuple[float, float], minutes: int) -> None:
    for _ in range(minutes):
        hass.states.async_set(_CAR, "away", {"longitude": position[0], "latitude": position[1]})
        freezer.tick(60)


async def timeline(client: MockHAClientWebSocket) -> list[_Row]:
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    return (await client.receive_json())["result"][_CAR]


async def test_phone_tracker_with_matching_sensors(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS), "mobile_app")
    client = await configure(hass, hass_ws_client)
    await drive(hass, freezer)
    charged, trip, *_ = await timeline(client)
    assert (set(charged), set(trip)) == (
        {"start", "end", "center", "zone", "place"},
        {"start", "end", "path", "distance_m", "activity"},
    )


async def test_unreadable_values(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client)
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    hass.states.async_set("sensor.car_energy", "unknown", {"unit_of_measurement": "kWh"})
    hass.states.async_set("sensor.car_odometer", "100", {"unit_of_measurement": "parsecs"})
    park(hass, freezer, (2, 1), 15)
    freezer.tick(300)
    hass.states.async_set(_CAR, "away", {"longitude": 2, "latitude": 1.01})
    hass.states.async_set("sensor.car_energy", "unavailable", {"unit_of_measurement": "kWh"})
    hass.states.async_set("sensor.car_odometer", "101", {"unit_of_measurement": "parsecs"})
    await hass.async_block_till_done()
    trip = (await timeline(client))[1]
    assert not {"energy_kwh", "odometer_m"} & trip.keys()


@pytest.mark.parametrize(
    ("keys", "expected"),
    [
        pytest.param({"energy_remaining"}, 14, id="energy"),
        pytest.param(set(), None, id="state-only"),
    ],
)
async def test_charge_without_energy_added(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    keys: set[str],
    expected: float | None,
) -> None:
    register_tesla(hass, frozenset({"charge_state_charging_state", *keys}))
    client = await configure(hass, hass_ws_client)
    await drive(hass, freezer)
    charged = (await timeline(client))[0]
    assert {key: charged.get(key) for key in ("charging_s", "charged_kwh", "battery")} == {
        "charging_s": 3600,
        "charged_kwh": expected,
        "battery": None,
    }


async def test_reading_after_parking(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client, "device_tracker.phone")
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    report(hass, energy=40)
    park(hass, freezer, (2, 1), 15)
    hass.states.async_set(_CAR, "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    before = (await timeline(client))[1]
    freezer.tick(30)
    report(hass, energy=39)
    await hass.async_block_till_done()
    after = (await timeline(client))[1]
    assert (before.get("energy_kwh"), after.get("energy_kwh")) == (None, 1)


async def test_sensors_set_on_the_track(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    client = await configure(hass, hass_ws_client, "person.other")
    entry = hass.config_entries.async_entries("route_timeline")[0]
    track = next(track for track in entry.subentries.values() if track.unique_id == _CAR)
    hass.config_entries.async_remove_subentry(entry, track.subentry_id)
    await hass.async_block_till_done()
    flow = await hass.config_entries.subentries.async_init((entry.entry_id, "track"), context={"source": "user"})
    sensors = {"energy": "sensor.car_energy", "charging": "sensor.car_charging"}
    await hass.config_entries.subentries.async_configure(flow["flow_id"], {"entity": _CAR, "vehicle": sensors})
    await hass.async_block_till_done()
    track = next(track for track in entry.subentries.values() if track.unique_id == _CAR)
    flow = await hass.config_entries.subentries.async_init(
        (entry.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    schema = flow["data_schema"]
    assert schema is not None
    vehicle = next(value for key, value in schema.schema.items() if key == "vehicle").schema.schema
    suggested = {str(key): key.description["suggested_value"] for key in vehicle if key.description}
    await drive(hass, freezer)
    charged, trip, *_ = await timeline(client)
    assert (dict(track.data), suggested, charged["charged_kwh"], trip["energy_kwh"]) == (
        {"entity": _CAR, **sensors},
        sensors,
        14,
        1.5,
    )
