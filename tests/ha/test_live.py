from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import statistics_during_period, validate_statistics
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import callback
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_system import US_CUSTOMARY_SYSTEM
from pytest_homeassistant_custom_component.common import async_fire_time_changed
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
    do_adhoc_statistics,
)

from custom_components.route_timeline import sensor
from custom_components.route_timeline.history import CHANGED, Days
from custom_components.route_timeline.live import parts

if TYPE_CHECKING:
    from collections.abc import Callable

    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import Event, HomeAssistant
    from pytest_mock import MockerFixture

    from route_timeline.day import Route, Visit

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]


async def test_entities_are_opt_in(hass: HomeAssistant, integration: ConfigEntry) -> None:
    assert (hass.states.async_entity_ids("sensor"), hass.states.async_entity_ids("event")) == ([], [])
    hass.states.async_set("person.demo", "home", {"friendly_name": "Sam"})
    await _expose(hass, integration, expose=True)
    assert sorted(
        entry.entity_id for entry in er.async_entries_for_config_entry(er.async_get(hass), integration.entry_id)
    ) == [
        "event.sam_movement",
        "sensor.sam_distance_today",
        "sensor.sam_driving_time_today",
        "sensor.sam_last_trip",
        "sensor.sam_stay_started",
    ]
    await _expose(hass, integration, expose=False)
    assert (
        er.async_entries_for_config_entry(er.async_get(hass), integration.entry_id),
        dr.async_entries_for_config_entry(dr.async_get(hass), integration.entry_id),
    ) == ([], [])


async def _expose(hass: HomeAssistant, integration: ConfigEntry, *, expose: bool) -> None:
    track = next(entry for entry in integration.subentries.values() if entry.unique_id == "person.demo")
    flow = await hass.config_entries.subentries.async_init(
        (integration.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    await hass.config_entries.subentries.async_configure(
        flow["flow_id"],
        {
            **{key: value for key, value in track.data.items() if key != "entity"},
            "expose": expose,
        },
    )
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_day_totals_stay_and_events(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=8))
    hass.states.async_set(
        "zone.office", "0", {"latitude": 1.1, "longitude": 2, "radius": 100, "friendly_name": "Office"}
    )
    _stay(hass, freezer, 1.0)
    await _expose(hass, integration, expose=True)
    events: list[Event] = []

    # A listener that is not a callback runs in the executor, where two events written back to back can swap.
    @callback
    def fired_event(event: Event) -> None:
        events.append(event)

    hass.bus.async_listen(
        "state_changed", fired_event, event_filter=callback(lambda data: data["entity_id"].startswith("event."))
    )
    hass.states.async_set("sensor.mode", "Driving")
    for step in range(1, 11):
        hass.states.async_set("person.demo", "away", {"latitude": 1 + step / 100, "longitude": 2})
        freezer.tick(60)
    hass.states.async_set("sensor.mode", "Still")
    _stay(hass, freezer, 1.1)
    for _ in range(2):
        freezer.tick(300)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    states = {state.entity_id: state for state in hass.states.async_all("sensor")}
    fired = [event.data["new_state"].attributes for event in events]
    assert [
        float(states["sensor.demo_distance_today"].state),
        float(states["sensor.demo_driving_time_today"].state),
        states["sensor.demo_stay_started"].attributes["zone"],
        [(attributes["event_type"], attributes.get("activity"), attributes.get("zone")) for attributes in fired],
        states["sensor.demo_last_trip"].state == fired[0]["end"],
        states["sensor.demo_stay_started"].state == fired[1]["start"],
    ] == [
        pytest.approx(11.1, abs=0.2),
        pytest.approx(10, abs=1),
        "Office",
        [("trip_ended", "Driving", None), ("stay_started", None, "Office")],
        True,
        True,
    ]


def _stay(hass: HomeAssistant, freezer: FrozenDateTimeFactory, latitude: float) -> None:
    for index in range(10):
        hass.states.async_set("person.demo", "home", {"latitude": latitude + index % 2 / 100000, "longitude": 2})
        freezer.tick(180)


def _trips(first: str, second: str, gap: int = 0) -> Callable[[float], list[Visit | Route]]:
    def rows(moment: float) -> list[Visit | Route]:
        return [
            {
                "start": start,
                "end": start + 600 - gap,
                "distance_m": 500,
                "activity": activity,
                "path": [],
                "times": [],
                "accuracy": [],
            }
            for start, activity in ((moment - 600, first), (moment, second))
        ]

    return rows


def _stays(moment: float) -> list[Visit | Route]:
    return [
        {"start": start, "end": start + 600, "center": (2, 1), "zone": None, "place": None}
        for start in (moment - 600, moment)
    ]


@pytest.mark.parametrize(
    ("day", "hours", "rows", "expected"),
    [
        pytest.param(date(2026, 6, 10), 0, _trips("Driving", "Driving"), [(-600, 600)], id="trip-midnight"),
        # The ride split from a walk in the same trip shares its boundary but is a trip of its own, even at midnight.
        pytest.param(
            date(2026, 6, 10), 0, _trips("Walking", "Driving"), [(-600, 0), (0, 600)], id="ride-split-midnight"
        ),
        pytest.param(date(2026, 6, 10), 10, _trips("Driving", "Driving"), [(-600, 0), (0, 600)], id="trip-daytime"),
        # Trips on either side of midnight that do not meet stay apart.
        pytest.param(
            date(2026, 6, 10), 0, _trips("Driving", "Driving", 60), [(-600, -60), (0, 540)], id="trips-apart-midnight"
        ),
        pytest.param(date(2026, 6, 10), 0, _stays, [(-600, 600)], id="stay-midnight"),
        pytest.param(date(2026, 6, 10), 10, _stays, [(-600, 0), (0, 600)], id="stay-daytime"),
        # Both DST changes happen at 02:00, so midnight still starts the local day.
        pytest.param(date(2026, 3, 8), 0, _trips("Driving", "Driving"), [(-600, 600)], id="dst-spring"),
        pytest.param(date(2026, 11, 1), 0, _trips("Driving", "Driving"), [(-600, 600)], id="dst-fall"),
        pytest.param(
            date(2026, 11, 1), 3, _trips("Driving", "Driving"), [(-600, 0), (0, 600)], id="dst-fall-after-change"
        ),
    ],
)
async def test_parts_join_only_at_midnight(
    hass: HomeAssistant,
    day: date,
    hours: int,
    rows: Callable[[float], list[Visit | Route]],
    expected: list[tuple[int, int]],
) -> None:
    await hass.config.async_set_time_zone("America/Los_Angeles")
    boundary = dt_util.start_of_local_day(day) + timedelta(hours=hours)
    assert [
        ((part.start - boundary).total_seconds(), (part.end - boundary).total_seconds())
        for part in parts(rows(boundary.timestamp()))
    ] == expected


@pytest.mark.parametrize(
    ("stops", "driving"),
    [pytest.param({"default_activity": "driving"}, 10, id="driving"), pytest.param({}, 0, id="unlabelled")],
)
async def test_car_without_activity_sensor_drives_by_default(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, stops: dict[str, str], driving: int
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=8))
    track = next(entry for entry in integration.subentries.values() if entry.unique_id == "device_tracker.demo_van")
    flow = await hass.config_entries.subentries.async_init(
        (integration.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    await hass.config_entries.subentries.async_configure(flow["flow_id"], {"expose": True, "stops": stops})
    await hass.async_block_till_done(wait_background_tasks=True)
    # Ten minutes at 10 km/h: too fast for a walk and too slow to name a drive, so only the default labels the trip.
    for latitude in (*[1.0 + index % 2 / 100000 for index in range(15)], *[1 + step * 0.0015 for step in range(1, 11)]):
        hass.states.async_set("device_tracker.demo_van", "away", {"latitude": latitude, "longitude": 2})
        freezer.tick(60)
    for index in range(10):
        hass.states.async_set(
            "device_tracker.demo_van", "away", {"latitude": 1.015 + index % 2 / 100000, "longitude": 2}
        )
        freezer.tick(60)
    for _ in range(2):
        freezer.tick(300)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    states = {state.entity_id: state.state for state in hass.states.async_all("sensor")}
    assert [
        float(states["sensor.device_tracker_demo_van_distance_today"]),
        float(states["sensor.device_tracker_demo_van_driving_time_today"]),
    ] == [
        pytest.approx(1.67, abs=0.05),
        pytest.approx(driving, abs=1),
    ]


async def test_backfill_statistics_once(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    freezer.move_to(dt_util.start_of_local_day() - timedelta(days=2) + timedelta(hours=9))
    _stay(hass, freezer, 1.0)
    hass.states.async_set("sensor.mode", "Driving")
    for step in range(1, 11):
        hass.states.async_set("person.demo", "away", {"latitude": 1 + step / 100, "longitude": 2})
        freezer.tick(60)
    hass.states.async_set("sensor.mode", "Still")
    _stay(hass, freezer, 1.1)
    freezer.move_to(dt_util.start_of_local_day() + timedelta(days=2, hours=10, minutes=30))
    await async_wait_recording_done(hass)
    await _expose(hass, integration, expose=True)
    await async_wait_recording_done(hass)
    statistics = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        dt_util.start_of_local_day() - timedelta(days=3),
        None,
        {"sensor.demo_distance_today", "sensor.demo_driving_time_today"},
        "day",
        None,
        {"state", "sum"},
    )
    imported = mocker.spy(sensor, "async_import_statistics")
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    # Each day keeps its amount as the state, while the sum stays at zero so no view shows a drop at the opt-in.
    assert (
        {key: [(round(row["state"] or 0, 1), row["sum"]) for row in rows] for key, rows in statistics.items()},
        imported.call_count,
    ) == (
        {
            "sensor.demo_distance_today": [(0, 0), (11.1, 0), (0, 0), (0, 0)],
            "sensor.demo_driving_time_today": [(0, 0), (10.3, 0), (0, 0), (0, 0)],
        },
        0,
    )


async def test_trip_and_stay_across_midnight(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight - timedelta(minutes=35))
    _stay(hass, freezer, 1.0)
    hass.states.async_set("sensor.mode", "Driving")
    for step in range(1, 11):
        hass.states.async_set("person.demo", "away", {"latitude": 1 + step / 100, "longitude": 2})
        freezer.tick(60)
    hass.states.async_set("sensor.mode", "Still")
    _stay(hass, freezer, 1.1)
    await _expose(hass, integration, expose=True)
    states = {state.entity_id: state for state in hass.states.async_all("sensor")}
    trip = states["sensor.demo_last_trip"]
    assert [
        datetime.fromisoformat(trip.attributes["start"]) < midnight < datetime.fromisoformat(trip.state),
        trip.attributes["distance_km"],
        float(states["sensor.demo_distance_today"].state),
    ] == [True, pytest.approx(11.1, abs=0.2), pytest.approx(trip.attributes["distance_km"] / 2, abs=1.2)]


async def test_stay_across_midnight(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight - timedelta(minutes=30))
    _stay(hass, freezer, 1.0)
    _stay(hass, freezer, 1.0)
    await _expose(hass, integration, expose=True)
    stay = hass.states.get("sensor.demo_stay_started")
    assert stay is not None
    assert datetime.fromisoformat(stay.state) == midnight - timedelta(minutes=30)


# The recorder plugin reads this fixture by name to compile statistics.
@pytest.fixture
def enable_statistics() -> bool:  # simplint: ignore[unused-fixture]  # Overrides the plugin's fixture.
    return True


async def test_backfill_meets_compiled_hours(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=8))
    _drive(hass, freezer)
    freezer.move_to(midnight + timedelta(hours=10, minutes=30))
    await async_wait_recording_done(hass)
    await _expose(hass, integration, expose=True)
    await _compile(hass, freezer, midnight + timedelta(hours=10, minutes=30), midnight + timedelta(hours=12))
    # A reload finds the rebuilt hours and imports nothing again.
    imported = mocker.spy(sensor, "async_import_statistics")
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    assert (await _hourly(hass, midnight), imported.call_count) == (
        [(0, 0)] * 8 + [(11.1, 0)] * 4,
        0,
    )


def _drive(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> None:
    _stay(hass, freezer, 1.0)
    hass.states.async_set("sensor.mode", "Driving")
    for step in range(1, 11):
        hass.states.async_set("person.demo", "away", {"latitude": 1 + step / 100, "longitude": 2})
        freezer.tick(60)
    hass.states.async_set("sensor.mode", "Still")
    _stay(hass, freezer, 1.1)


async def _compile(hass: HomeAssistant, freezer: FrozenDateTimeFactory, start: datetime, end: datetime) -> None:
    freezer.move_to(end + timedelta(minutes=10))
    while start < end:
        do_adhoc_statistics(hass, start=dt_util.as_utc(start))
        await async_wait_recording_done(hass)
        start += timedelta(minutes=5)


async def _hourly(
    hass: HomeAssistant, start: datetime, units: dict[str, str] | None = None
) -> list[tuple[float, float]]:
    await async_wait_recording_done(hass)
    rows = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        start,
        None,
        {"sensor.demo_distance_today"},
        "hour",
        units,
        {"state", "change"},
    )
    return [(round(row["state"] or 0, 1), round(row["change"] or 0, 1)) for row in rows["sensor.demo_distance_today"]]


# Moving days ahead runs the archive catch-up, which stores its months on disk.
@pytest.mark.usefixtures("disk")
async def test_opt_out_leaves_a_gap(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=10, minutes=30))
    hass.states.async_set("person.demo", "home", {"latitude": 1, "longitude": 2})
    await _expose(hass, integration, expose=True)
    await _compile(hass, freezer, midnight + timedelta(hours=10, minutes=30), midnight + timedelta(hours=12))
    await _expose(hass, integration, expose=False)
    freezer.move_to(midnight + timedelta(days=1, hours=8))
    _drive(hass, freezer)
    freezer.move_to(midnight + timedelta(days=1, hours=10, minutes=30))
    await async_wait_recording_done(hass)
    imported = mocker.spy(sensor, "async_import_statistics")
    await _expose(hass, integration, expose=True)
    later = midnight + timedelta(days=1, hours=10, minutes=30)
    await _compile(hass, freezer, later, later + timedelta(minutes=90))
    # Statistics only continue once the recorder compiles again; the days in between stay empty.
    assert (len(await _hourly(hass, midnight)), imported.call_count) == (12 + 2, 0)


async def test_longer_retention_rebuilds_nothing(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=10, minutes=30))
    hass.states.async_set("person.demo", "home", {"latitude": 1, "longitude": 2})
    await _expose(hass, integration, expose=True)
    rows = len(await _hourly(hass, midnight - timedelta(days=30)))
    mocker.patch.object(get_instance(hass), "keep_days", 20)
    imported = mocker.spy(sensor, "async_import_statistics")
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    # Days the recorder already purged stay out rather than coming back as empty rows.
    assert (rows, len(await _hourly(hass, midnight - timedelta(days=30))), imported.call_count) == (250, 250, 0)


async def test_backfill_keeps_its_own_unit(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    hass.config.units = US_CUSTOMARY_SYSTEM
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight + timedelta(hours=8))
    _drive(hass, freezer)
    freezer.move_to(midnight + timedelta(hours=10, minutes=30))
    await async_wait_recording_done(hass)
    await _expose(hass, integration, expose=True)
    await _compile(hass, freezer, midnight + timedelta(hours=10, minutes=30), midnight + timedelta(hours=12))
    state = hass.states.get("sensor.demo_distance_today")
    assert state is not None
    issues = await get_instance(hass).async_add_executor_job(validate_statistics, hass)
    assert (
        state.attributes["unit_of_measurement"],
        await _hourly(hass, midnight, {"distance": "km"}),
        issues,
    ) == ("mi", [(0, 0)] * 8 + [(11.1, 0)] * 4, {})


# Moving days ahead runs the archive catch-up, which stores its months on disk.
@pytest.mark.usefixtures("disk")
async def test_backfill_splits_half_hour_days(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    await hass.config.async_update(time_zone="Asia/Kolkata")
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight - timedelta(minutes=25))
    _drive(hass, freezer)
    freezer.move_to(midnight + timedelta(hours=3))
    await async_wait_recording_done(hass)
    await _expose(hass, integration, expose=True)
    await async_wait_recording_done(hass)
    rows = await get_instance(hass).async_add_executor_job(
        statistics_during_period,
        hass,
        midnight - timedelta(hours=1),
        None,
        {"sensor.demo_distance_today"},
        "hour",
        None,
        {"state", "last_reset"},
    )
    # Local midnight falls at half past the hour, so this hour ends on the new day.
    straddling = next(
        row
        for row in rows["sensor.demo_distance_today"]
        if row["start"] == (midnight - timedelta(minutes=30)).timestamp()
    )
    assert (straddling["state"], straddling["last_reset"]) == (pytest.approx(11.1, abs=0.05), midnight.timestamp())


async def test_stay_started_days_ago(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    freezer.move_to(dt_util.start_of_local_day() - timedelta(days=3) + timedelta(hours=10))
    _drive(hass, freezer)
    arrived = dt_util.now() - timedelta(minutes=30)
    for _ in range(140):
        _stay(hass, freezer, 1.1)
    await async_wait_recording_done(hass)
    await _expose(hass, integration, expose=True)
    stay, trip = hass.states.get("sensor.demo_stay_started"), hass.states.get("sensor.demo_last_trip")
    assert stay is not None
    assert trip is not None
    assert (
        datetime.fromisoformat(stay.state) - arrived < timedelta(minutes=4),
        datetime.fromisoformat(trip.state) == datetime.fromisoformat(stay.state),
    ) == (True, True)


@pytest.mark.parametrize(
    ("target", "state"),
    [
        pytest.param("read", ConfigEntryState.SETUP_RETRY, id="refresh"),
        pytest.param("platforms", ConfigEntryState.SETUP_ERROR, id="platforms"),
    ],
)
async def test_failed_setup_stops_listening(
    hass: HomeAssistant, integration: ConfigEntry, mocker: MockerFixture, target: str, state: ConfigEntryState
) -> None:
    await _expose(hass, integration, expose=True)
    patched = {"read": (Days, "read"), "platforms": (hass.config_entries, "async_forward_entry_setups")}[target]
    mocker.patch.object(*patched, autospec=True, side_effect=RuntimeError("database is locked"))
    await hass.config_entries.async_reload(integration.entry_id)
    await hass.async_block_till_done()
    fired: list[str] = []
    async_dispatcher_connect(hass, CHANGED, fired.append)
    hass.states.async_set("person.demo", "home", {"latitude": 1.5, "longitude": 2})
    await hass.async_block_till_done()
    assert (integration.state, fired) == (state, [])


async def test_commuter_reads_two_days(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    midnight = dt_util.start_of_local_day()
    for back in (3, 2, 1):
        freezer.move_to(midnight - timedelta(days=back) + timedelta(hours=8))
        _drive(hass, freezer)
    freezer.move_to(midnight + timedelta(hours=6))
    _stay(hass, freezer, 1.1)
    await async_wait_recording_done(hass)
    read = mocker.spy(Days, "read")
    await _expose(hass, integration, expose=True)
    # The stay that began yesterday evening is in yesterday's day, so the summary reads no earlier day; the other read
    # is the statistics backfill over the ten days the recorder keeps and today.
    assert [len(call.args[1]) for call in read.call_args_list] == [2, 11]


async def test_device_named_before_the_tracker_has_a_state(hass: HomeAssistant, integration: ConfigEntry) -> None:
    er.async_get(hass).async_get_or_create("person", "person", "demo", suggested_object_id="demo", original_name="Sam")
    await _expose(hass, integration, expose=True)
    assert [device.name for device in dr.async_entries_for_config_entry(dr.async_get(hass), integration.entry_id)] == [
        "Sam"
    ]


async def test_other_trackers_do_not_refresh(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    await _expose(hass, integration, expose=True)
    # Setting up announces every day as changed, which refreshes once after the cooldown.
    freezer.tick(61)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    read = mocker.spy(Days, "read")
    for index in range(30):
        hass.states.async_set("device_tracker.demo_van", "away", {"latitude": 1 + index / 1000, "longitude": 2})
        freezer.tick(5)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    ignored = read.call_count
    hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 2})
    freezer.tick(61)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert (ignored, {tuple(call.args[2]) for call in read.call_args_list}) == (0, {("person.demo",)})


# The entry stays loaded, so its nightly archive timer outlives the test.
@pytest.mark.parametrize("expected_lingering_timers", [True])
async def test_failed_unload_keeps_listening(
    hass: HomeAssistant, integration: ConfigEntry, mocker: MockerFixture
) -> None:
    mocker.patch.object(hass.config_entries, "async_unload_platforms", autospec=True, return_value=False)
    fired: list[str] = []
    async_dispatcher_connect(hass, CHANGED, fired.append)
    unloaded = await hass.config_entries.async_unload(integration.entry_id)
    hass.states.async_set("person.demo", "home", {"latitude": 1.5, "longitude": 2})
    await hass.async_block_till_done()
    # The tracker's first state also starts the Repairs check; let it run and its cooldown end.
    for delay in (6, 12):
        async_fire_time_changed(hass, dt_util.utcnow() + timedelta(seconds=delay))
        await hass.async_block_till_done()
    assert (unloaded, bool(fired)) == (False, True)
