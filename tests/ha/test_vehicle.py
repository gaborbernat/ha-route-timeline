from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import MappingProxyType
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.core import State
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.route_timeline.vehicle import annotate, detect

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator

    _Row = dict[str, float | str | list[float] | list[list[float]] | None]
    _Field = float | str | list[float] | list[list[float]] | None

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "nightly_ran"),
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


def register_tesla(
    hass: HomeAssistant, keys: frozenset[str], platform: str = "teslemetry", disabled: frozenset[str] = frozenset()
) -> None:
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
            domain,
            platform,
            key,
            device_id=device.id,
            translation_key=key,
            suggested_object_id=name,
            disabled_by=er.RegistryEntryDisabler.INTEGRATION if key in disabled else None,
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
    readings = {"charging_s", "charged_kwh", "battery", "energy_kwh", "odometer_m"}
    assert (readings & charged.keys(), readings & trip.keys(), "start" in trip) == (set(), set(), True)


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
        {"entity": _CAR, "expose": False, **sensors},
        sensors,
        14,
        1.5,
    )


async def test_disabled_and_tessie_sensors(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    # Teslemetry ships energy remaining and the odometer disabled; enabling one keeps its entity id.
    register_tesla(hass, frozenset(_SENSORS), disabled=frozenset({"energy_remaining", "vehicle_state_odometer"}))
    client = await configure(hass, hass_ws_client)
    await drive(hass, freezer)
    trip = (await timeline(client))[1]
    assert (trip["energy_kwh"], trip["odometer_m"]) == (1.5, pytest.approx(2414.016))


@pytest.mark.parametrize(
    ("keys", "expected"),
    [
        # The usable level is what the car can drive on.
        pytest.param(
            ("charge_state_usable_battery_level", "charge_state_battery_level"),
            {"battery": "sensor.charge_state_usable_battery_level"},
            id="usable-first",
        ),
        pytest.param(
            ("charge_state_battery_level", "charge_state_usable_battery_level"),
            {"battery": "sensor.charge_state_usable_battery_level"},
            id="usable-last",
        ),
        pytest.param(
            ("energy_remaining", "charge_state_energy_remaining"),
            {"energy": "sensor.energy_remaining"},
            id="remaining-first",
        ),
        pytest.param(
            ("charge_state_energy_remaining", "energy_remaining"),
            {"energy": "sensor.energy_remaining"},
            id="remaining-last",
        ),
    ],
)
def test_detect_prefers_one_sensor_per_reading(
    hass: HomeAssistant, keys: tuple[str, str], expected: dict[str, str]
) -> None:
    # The registry's order changes when the integration is added again, and the archive keys its days on the choice.
    entry = MockConfigEntry(domain="teslemetry")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, identifiers={("teslemetry", "vin")})
    registry = er.async_get(hass)
    tracker = registry.async_get_or_create("device_tracker", "teslemetry", "location", device_id=device.id).entity_id
    for key in keys:
        registry.async_get_or_create(
            "sensor", "teslemetry", key, device_id=device.id, translation_key=key, suggested_object_id=key
        )
    assert detect(hass, tracker) == expected


def test_tessie_names(hass: HomeAssistant) -> None:
    entry = MockConfigEntry(domain="tessie")
    entry.add_to_hass(hass)
    device = dr.async_get(hass).async_get_or_create(config_entry_id=entry.entry_id, identifiers={("tessie", "vin")})
    registry = er.async_get(hass)
    for domain, key in (
        ("device_tracker", "location"),
        ("sensor", "charge_state_usable_battery_level"),
        ("sensor", "charge_state_energy_remaining"),
    ):
        registry.async_get_or_create(
            domain, "tessie", key, device_id=device.id, translation_key=key, suggested_object_id=key
        )
    tracker = registry.async_get_entity_id("device_tracker", "tessie", "location")
    assert tracker is not None
    assert detect(hass, tracker) == {
        "battery": "sensor.charge_state_usable_battery_level",
        "energy": "sensor.charge_state_energy_remaining",
    }


async def test_sensor_set_on_a_tesla_track_wins(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client)
    entry = hass.config_entries.async_entries("route_timeline")[0]
    track = next(iter(entry.subentries.values()))
    flow = await hass.config_entries.subentries.async_init(
        (entry.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    # Energy remaining read as a battery level cannot convert to kWh, so the trip loses its energy figure.
    result = await hass.config_entries.subentries.async_configure(
        flow["flow_id"], {"vehicle": {"energy": "sensor.car_battery"}}
    )
    await hass.async_block_till_done()
    await drive(hass, freezer)
    trip = (await timeline(client))[1]
    assert (result["reason"], dict(track.data), "energy_kwh" in trip, trip["battery"]) == (
        "reconfigure_successful",
        {"entity": _CAR, "expose": False, "energy": "sensor.car_battery"},
        False,
        [70, 68],
    )


async def test_reading_after_parking_reaches_the_card(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client)
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    await client.receive_json()
    hass.states.async_set(_CAR, "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await pushed(client)
    freezer.tick(30)
    report(hass, energy=39)
    await hass.async_block_till_done()
    soon = await pushed(client)
    freezer.tick(600)
    report(hass, energy=38)
    await hass.async_block_till_done()
    assert (dt_util.now().date().isoformat() in soon, await pushed(client)) == (True, set())


async def pushed(client: MockHAClientWebSocket) -> set[str]:
    await client.send_json_auto_id({"type": "ping"})
    days = set()
    while (message := await client.receive_json())["type"] == "event":
        days.add(message["event"])
    return days


async def test_purging_a_vehicle_sensor(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> None:
    register_tesla(hass, frozenset(_SENSORS))
    client = await configure(hass, hass_ws_client)
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    subscription = (await client.receive_json())["id"]
    await hass.services.async_call("recorder", "purge_entities", {"entity_id": "sensor.car_energy"}, blocking=True)
    assert await client.receive_json() == {"id": subscription, "type": "event", "event": "*"}


_ORIGIN: Final[datetime] = datetime(2026, 1, 1, tzinfo=UTC)


@pytest.mark.parametrize(
    ("states", "expected"),
    [
        pytest.param([("50", 0, "kWh", None), ("unavailable", 15, "kWh", None)], {}, id="unreadable-during"),
        pytest.param([("50", 0, "kWh", None), ("50", 15, "kWh", 0)], {}, id="attributes-only"),
        pytest.param([("50", 0, "kWh", None), ("49", 15, "kWh", None)], {"energy_kwh": 1}, id="used"),
        pytest.param([("50", 15, "kWh", None)], {}, id="nothing-before"),
    ],
)
def test_energy_during_a_drive(
    states: list[tuple[str, int, str | None, int | None]], expected: dict[str, float]
) -> None:
    rows = _rows("sensor.energy", states)
    (trip,) = annotate(
        [_segment(10, 20, path=[[0, 0]], distance_m=1, activity=None)],
        {"sensor.energy": rows},
        {"energy": "sensor.energy"},
    )
    assert {key: value for key, value in trip.items() if key == "energy_kwh"} == expected


def _rows(entity: str, states: list[tuple[str, int, str | None, int | None]]) -> list[tuple[float, State]]:
    rows = []
    for value, minute, unit, changed in states:
        updated = _ORIGIN + timedelta(minutes=minute)
        since = updated if changed is None else _ORIGIN + timedelta(minutes=changed)
        attributes = {"unit_of_measurement": unit} if unit else {}
        rows.append((updated.timestamp(), State(entity, value, attributes, last_changed=since, last_updated=updated)))
    return rows


def _segment(start: int, end: int, **fields: _Field) -> dict[str, _Field]:
    return {
        "start": (_ORIGIN + timedelta(minutes=start)).timestamp(),
        "end": (_ORIGIN + timedelta(minutes=end)).timestamp(),
    } | fields


@pytest.mark.parametrize(
    ("states", "expected"),
    [
        pytest.param([("nan", 0, "%", None), ("60", 15, "%", None)], None, id="nan"),
        pytest.param([("70", 0, None, None), ("60", 15, None, None)], (70, 60), id="no-unit"),
        pytest.param([("70", 0, "V", None), ("60", 15, "V", None)], None, id="volts"),
    ],
)
def test_battery_during_a_drive(
    states: list[tuple[str, int, str | None, int | None]], expected: tuple[float, float] | None
) -> None:
    rows = _rows("sensor.battery", states)
    (trip,) = annotate(
        [_segment(10, 20, path=[[0, 0]], distance_m=1, activity=None)],
        {"sensor.battery": rows},
        {"battery": "sensor.battery"},
    )
    assert trip.get("battery") == expected


@pytest.mark.parametrize(
    ("charging", "added", "stay", "expected"),
    [
        pytest.param([("charging", 0), ("complete", 100)], [("40", 0)], (60, 70), None, id="earlier-session"),
        pytest.param(
            [("charging", 100), ("complete", 400)], [("40", 0), ("0", 101), ("9", 200)], (90, 400), 9, id="new-session"
        ),
        pytest.param([("on", 0), ("off", 400)], [("0", 0), ("13", 120), ("40", 360)], (120, 400), 27, id="next-day"),
        pytest.param(
            [("charge_in_progress", 0), ("charge_ended", 400)],
            [("0", 0), ("13", 120), ("40", 360)],
            (0, 120),
            13,
            id="first-day",
        ),
    ],
)
def test_charge_sessions(
    charging: list[tuple[str, int]], added: list[tuple[str, int]], stay: tuple[int, int], expected: float | None
) -> None:
    rows = {
        "sensor.charging": _rows("sensor.charging", [(value, minute, None, None) for value, minute in charging]),
        "sensor.added": _rows("sensor.added", [(value, minute, "kWh", None) for value, minute in added]),
    }
    (visit,) = annotate(
        [_segment(*stay, center=[0, 0], zone=None, place=None)],
        rows,
        {
            "charging": "sensor.charging",
            "charge_added": "sensor.added",
        },
    )
    assert visit.get("charged_kwh") == expected
