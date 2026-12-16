from __future__ import annotations

import json
from datetime import timedelta
from types import MappingProxyType
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.components.recorder import get_instance
from homeassistant.config_entries import ConfigEntryDisabler, ConfigSubentry
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed
from pytest_homeassistant_custom_component.components.diagnostics import get_diagnostics_for_config_entry
from test_vehicle import register_tesla

from custom_components.route_timeline.live import Stay, Summary, Trip

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import ClientSessionGenerator, MockHAClientWebSocket
    from pytest_mock import MockerFixture

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]


async def test_track_issues(hass: HomeAssistant, integration: ConfigEntry, mocker: MockerFixture) -> None:
    hass.states.async_set("person.demo", "home")
    hass.states.async_set("sensor.mode", "Still")
    hass.states.async_set("device_tracker.demo_van", "away")
    hass.states.async_set("sensor.van_odometer", "1200")
    mocker.patch.object(get_instance(hass), "entity_filter", {"person.demo", "sensor.label"}.__contains__)
    van = next(track for track in integration.subentries.values() if track.unique_id == "device_tracker.demo_van")
    hass.config_entries.async_update_subentry(
        integration, van, data={**van.data, "battery": "sensor.van_battery", "odometer": "sensor.van_odometer"}
    )
    await hass.async_block_till_done()
    assert _issues(hass) == [
        ("excluded_sensor", {"track": "person.demo", "entity": "sensor.mode"}),
        ("excluded_sensor", {"track": "device_tracker.demo_van", "entity": "sensor.van_odometer"}),
        ("excluded_tracker", {"track": "device_tracker.demo_van", "entity": "device_tracker.demo_van"}),
        ("missing_sensor", {"track": "person.demo", "entity": "sensor.label"}),
        ("missing_sensor", {"track": "device_tracker.demo_van", "entity": "sensor.van_battery"}),
    ]


def _issues(hass: HomeAssistant, key: str | None = None) -> list[tuple[str | None, dict[str, str]]]:
    # Issue ids carry random subentry ids, so order by what the issue says.
    return sorted(
        (
            (issue.translation_key, issue.translation_placeholders or {})
            for (domain, _), issue in ir.async_get(hass).issues.items()
            if domain == "route_timeline" and (key is None or issue.translation_key == key)
        ),
        key=lambda issue: (issue[0] or "", issue[1].get("entity", "")),
    )


async def test_track_issues_follow_changes(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    registry = er.async_get(hass)
    registry.async_get_or_create("sensor", "demo", "mode", suggested_object_id="mode")
    hass.states.async_set("person.demo", "home")
    hass.states.async_set("sensor.mode", "Still")
    hass.states.async_set("device_tracker.demo_van", "away")
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done()
    hass.states.async_set("sensor.label", "Shop")
    hass.states.async_remove("device_tracker.demo_van")
    registry.async_update_entity("sensor.mode", disabled_by=er.RegistryEntryDisabler.USER)
    await hass.async_block_till_done()
    before = _issues(hass)
    freezer.tick(6)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert (before, _issues(hass)) == (
        [("missing_sensor", {"track": "person.demo", "entity": "sensor.label"})],
        [
            ("disabled_entity", {"track": "person.demo", "entity": "sensor.mode"}),
            ("missing_tracker", {"track": "device_tracker.demo_van", "entity": "device_tracker.demo_van"}),
        ],
    )


async def test_moving_tracker_skips_checks(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    hass.states.async_set("person.demo", "home")
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done()
    created = mocker.spy(ir, "async_create_issue")
    hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 2})
    freezer.tick(6)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert created.call_count == 0


async def test_detected_car_sensor_issues(hass: HomeAssistant, integration: ConfigEntry) -> None:
    register_tesla(hass, frozenset({"charge_state_battery_level"}), disabled=frozenset({"charge_state_battery_level"}))
    hass.config_entries.async_add_subentry(
        integration,
        ConfigSubentry(
            data=MappingProxyType({"entity": "device_tracker.car_location"}),
            subentry_type="track",
            title="device_tracker.car_location",
            unique_id="device_tracker.car_location",
        ),
    )
    await hass.async_block_till_done()
    assert _issues(hass, "disabled_entity") == [
        ("disabled_entity", {"track": "device_tracker.car_location", "entity": "sensor.car_battery"})
    ]


@pytest.mark.usefixtures("old_history")
async def test_reload_keeps_issues_and_disable_clears_them(
    hass: HomeAssistant, integration: ConfigEntry, client: MockHAClientWebSocket
) -> None:
    start = dt_util.now().date() - timedelta(days=30)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": start.isoformat()})
    await client.receive_json()
    raised = [key for key, _ in _issues(hass)]
    # An ignored issue would come back on every reload if unloading cleared it.
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done()
    kept = [key for key, _ in _issues(hass)]
    await hass.config_entries.async_set_disabled_by(integration.entry_id, ConfigEntryDisabler.USER)
    assert (raised, kept, _issues(hass)) == (
        ["missing_sensor", "missing_sensor", "missing_tracker", "missing_tracker", "short_retention"],
        ["missing_sensor", "missing_sensor", "missing_tracker", "missing_tracker", "short_retention"],
        [],
    )


async def test_remove_clears_issues(hass: HomeAssistant, integration: ConfigEntry) -> None:
    raised = [key for key, _ in _issues(hass)]
    await hass.config_entries.async_remove(integration.entry_id)
    assert (raised, _issues(hass)) == (
        ["missing_sensor", "missing_sensor", "missing_tracker", "missing_tracker"],
        [],
    )


@pytest.mark.usefixtures("old_history")
@pytest.mark.parametrize(
    ("days", "expected"),
    [
        pytest.param(9, [], id="kept"),
        # Ten days back reaches past the recorder's ten times 24 hours, so that day's morning is gone.
        pytest.param(10, [("short_retention", {"requested": "10", "kept": "10"})], id="purged"),
    ],
)
async def test_short_retention(
    hass: HomeAssistant, client: MockHAClientWebSocket, days: int, expected: list[tuple[str, dict[str, str]]]
) -> None:
    start = dt_util.now().date() - timedelta(days=days)
    await client.send_json_auto_id({
        "type": "route_timeline/days",
        "start": start.isoformat(),
        "end": start.isoformat(),
    })
    await client.receive_json()
    assert _issues(hass, "short_retention") == expected


@pytest.mark.usefixtures("old_history")
async def test_short_retention_holds_until_the_recorder_keeps_enough(
    hass: HomeAssistant, client: MockHAClientWebSocket, mocker: MockerFixture
) -> None:
    held = []
    for back in (30, 0):
        day = dt_util.now().date() - timedelta(days=back)
        await client.send_json_auto_id({"type": "route_timeline/day", "date": day.isoformat()})
        await client.receive_json()
        held.append(_issues(hass, "short_retention"))
    mocker.patch.object(get_instance(hass), "keep_days", 31)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    await client.receive_json()
    assert (held, _issues(hass, "short_retention")) == (
        [[("short_retention", {"requested": "30", "kept": "10"})]] * 2,
        [],
    )


@pytest.mark.parametrize(
    ("raised", "back"),
    [
        # A month grid starts before the oldest history: no retention would show those days.
        pytest.param([], 30, id="before-history"),
        # An issue raised for such days before clears on the next request.
        pytest.param([{"requested": "80", "kept": "10"}], 0, id="raised-before-history"),
    ],
)
async def test_short_retention_ignores_days_before_history(
    hass: HomeAssistant, client: MockHAClientWebSocket, raised: list[dict[str, str]], back: int
) -> None:
    for placeholders in raised:
        ir.async_create_issue(
            hass,
            "route_timeline",
            "short_retention",
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key="short_retention",
            translation_placeholders=placeholders,
        )
    day = dt_util.now().date() - timedelta(days=back)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": day.isoformat()})
    await client.receive_json()
    assert _issues(hass, "short_retention") == []


async def test_diagnostics(
    hass: HomeAssistant, integration: ConfigEntry, hass_client: ClientSessionGenerator, freezer: FrozenDateTimeFactory
) -> None:
    hass.states.async_set(
        "person.demo",
        "Office",
        {
            "latitude": 47.5,
            "longitude": 19.0,
            "gps_accuracy": 5,
            "altitude": 120,
            "source_type": "gps",
            "user_id": "abc",
            "in_zones": ["zone.office"],
        },
    )
    hass.states.async_set("sensor.label", "1 Main Street")
    hass.states.async_set("device_tracker.demo_van", "not_home")
    # The client's access token lasts 30 minutes from the start of the test.
    freezer.tick(timedelta(minutes=10))
    hass.states.async_set(
        "person.demo", "Office", {"latitude": 47.5001, "longitude": 19.0, "gps_accuracy": 5, "source_type": "gps"}
    )
    changed = dt_util.now() - timedelta(minutes=10)
    now = dt_util.now()
    stay = Stay(start=changed, end=now, zone="Office", place="1 Main Street")
    trip = Trip(start=changed - timedelta(minutes=20), end=changed, distance_km=4.2, activity="Driving")
    integration.runtime_data.today.async_set_updated_data({
        "person.demo": Summary(day=changed.date(), distance_km=4.2, driving_min=20, stay=stay, trip=trip)
    })
    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, integration)
    text = json.dumps(diagnostics)
    assert (
        diagnostics["states"],
        [word for word in ("47.5", "Office", "Main Street", "abc", "120") if word in text],
        diagnostics["today"],
    ) == (
        {
            "device_tracker.demo_van": {
                "domain": "device_tracker",
                "state": "not_home",
                "attributes": [],
                "gps_accuracy": None,
                "source_type": None,
                "last_changed": dt_util.as_utc(changed).isoformat(),
                "last_updated": dt_util.as_utc(changed).isoformat(),
            },
            "person.demo": {
                "domain": "person",
                "state": "zone",
                "attributes": ["gps_accuracy", "latitude", "longitude", "source_type"],
                "gps_accuracy": 5,
                "source_type": "gps",
                "last_changed": dt_util.as_utc(changed).isoformat(),
                "last_updated": dt_util.as_utc(now).isoformat(),
            },
            "sensor.label": {
                "domain": "sensor",
                "state": "set",
                "attributes": [],
                "gps_accuracy": None,
                "source_type": None,
                "last_changed": dt_util.as_utc(changed).isoformat(),
                "last_updated": dt_util.as_utc(changed).isoformat(),
            },
            "sensor.mode": None,
        },
        [],
        {
            "person.demo": {
                "day": changed.date().isoformat(),
                "distance_km": 4.2,
                "driving_min": 20,
                "stay": {
                    "start": changed.isoformat(),
                    "end": now.isoformat(),
                    "zone": "**REDACTED**",
                    "place": "**REDACTED**",
                },
                "trip": {
                    "start": (changed - timedelta(minutes=20)).isoformat(),
                    "end": changed.isoformat(),
                    "distance_km": 4.2,
                    "activity": "Driving",
                },
            }
        },
    )


async def test_diagnostics_without_runtime(
    hass: HomeAssistant, integration: ConfigEntry, hass_client: ClientSessionGenerator
) -> None:
    await hass.config_entries.async_set_disabled_by(integration.entry_id, ConfigEntryDisabler.USER)
    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, integration)
    assert (sorted(diagnostics), diagnostics["recorder"]) == (
        ["recorder", "settings", "states", "tracks"],
        {"keep_days": 10, "auto_purge": True},
    )
