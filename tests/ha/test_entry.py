from __future__ import annotations

import asyncio
import json
import threading
from datetime import date, timedelta
from pathlib import Path
from types import MappingProxyType
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL
from homeassistant.components.recorder import get_instance, history, purge
from homeassistant.components.recorder.db_schema import States
from homeassistant.components.recorder.util import session_scope
from homeassistant.config_entries import ConfigEntryState, ConfigSubentry
from homeassistant.data_entry_flow import FlowResultType, InvalidData
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed
from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_purge_done,
    async_wait_recording_done,
)
from sqlalchemy import update
from test_archive import slowed

from custom_components import route_timeline
from custom_components.route_timeline import history as route_history
from custom_components.route_timeline.history import CHANGED

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.components.recorder.tasks import RecorderTask
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import Event, EventStateChangedData, HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator
    from pytest_mock import MockerFixture

    from custom_components.route_timeline.frequent import Answer
    from custom_components.route_timeline.history import Snapshot

Stored = dict[str, dict[str, list[float]]]
pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]


async def test_history(hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    hass.states.async_set("person.demo", "unavailable")
    freezer.tick(1)
    hass.states.async_set("person.demo", "away", {"latitude": 300, "longitude": 1})
    freezer.tick(1)
    hass.states.async_set("sensor.mode", "Bike")
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(180)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    result = await client.receive_json()
    assert result["result"] == {
        "device_tracker.demo_van": [],
        "person.demo": [
            {
                "start": dt_util.now().timestamp() - 180,
                "end": dt_util.now().timestamp(),
                "activity": "Bike",
                "path": [[2, 1], [2, 1.01]],
                "times": [0, 180],
                "accuracy": [0, 0],
                "distance_m": pytest.approx(1111.95, abs=0.1),
            }
        ],
    }


# Moving past 03:17 runs the nightly archive, which stores its months on disk. The test waits for it, so the archive
# does not outlive the recorder it reads.
@pytest.mark.usefixtures("disk")
async def test_overnight_stay_from_repeated_reports(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    evening = dt_util.start_of_local_day() + timedelta(hours=17, minutes=50)
    freezer.move_to(evening)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    freezer.tick(600)
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    for _ in range(14):
        freezer.tick(3600)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    departure = dt_util.now().timestamp()
    freezer.tick(600)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    midnight = dt_util.start_of_local_day(evening.date() + timedelta(days=1)).timestamp()
    assert [*await stops(client, evening.date()), *await stops(client, evening.date() + timedelta(days=1))] == [
        (pytest.approx(evening.timestamp() + 600, abs=600), midnight, [2, 1]),
        (midnight, pytest.approx(departure, abs=600), [2, 1]),
    ]


async def stops(client: MockHAClientWebSocket, selected: date) -> list[tuple[float, float, list[float]]]:
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected.isoformat()})
    rows = (await client.receive_json())["result"]["person.demo"]
    return [(row["start"], row["end"], row["center"]) for row in rows if "center" in row]


# Moving past 03:17 runs the nightly archive, which stores its months on disk. The test waits for it, so the archive
# does not outlive the recorder it reads.
@pytest.mark.usefixtures("disk")
@pytest.mark.parametrize(("reports", "expected"), [pytest.param(60, 1, id="reported"), pytest.param(0, 0, id="silent")])
async def test_stay_from_before_the_window(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, reports: int, expected: int
) -> None:
    morning = dt_util.start_of_local_day() + timedelta(hours=10)
    freezer.move_to(morning)
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    for _ in range(reports):
        freezer.tick(3600)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    freezer.move_to(morning + timedelta(hours=60))
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)
    selected = morning.date() + timedelta(days=2)
    start = dt_util.start_of_local_day(selected).timestamp()
    assert await stops(client, selected) == [(start, dt_util.now().timestamp(), [2, 1])][:expected]


@pytest.mark.parametrize("days_after_arrival", [0, 1, 2])
async def test_stay_outliving_the_purged_history(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory, days_after_arrival: int
) -> None:
    # Clock jumps close open websockets, and a new one only authenticates near the time its token was issued.
    now = dt_util.now()
    arrival = dt_util.start_of_local_day() - timedelta(days=12) + timedelta(hours=22)
    freezer.move_to(arrival)
    hass.states.async_set("sensor.label", "Home")
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    await get_instance(hass).async_block_till_done()
    while dt_util.now() + timedelta(hours=1) <= now:
        freezer.tick(3600)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    await hass.services.async_call("recorder", "purge", {"keep_days": 10}, blocking=True)
    await async_wait_purge_done(hass)
    selected = arrival.date() + timedelta(days=days_after_arrival)
    freezer.move_to(now)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected.isoformat()})
    rows = (await client.receive_json())["result"]["person.demo"]
    start = max(dt_util.start_of_local_day(selected), arrival).timestamp()
    end = dt_util.start_of_local_day(selected + timedelta(days=1)).timestamp()
    assert [(row["start"], row["end"], row["place"]) for row in rows] == [(start, end, "Home")]


@pytest.mark.parametrize("offline", ["unavailable", "unknown"])
async def test_offline_activity_keeps_one_trip(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, offline: str
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    for mode, minutes in (("Automotive", range(4)), (offline, range(4, 6)), ("Automotive", range(6, 10))):
        hass.states.async_set("sensor.mode", mode)
        for minute in minutes:
            hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1 + minute / 100})
            freezer.tick(60)
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    rows = (await client.receive_json())["result"]["person.demo"]
    assert [row["activity"] for row in rows] == ["Driving"]


async def test_unknown_place_counts_as_unnamed_time(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    for label, minutes in (("Cafe", 10), ("unknown", 30), ("Gym", 20)):
        hass.states.async_set("sensor.label", label)
        for _ in range(minutes):
            hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
            freezer.tick(60)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.1})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    rows = (await client.receive_json())["result"]["person.demo"]
    assert [row["place"] for row in rows if "center" in row] == ["Gym"]


async def test_live_update(hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    response = await client.receive_json()
    assert response["success"]
    hass.states.async_set("person.demo", "away")
    notifications = [await client.receive_json(), await client.receive_json(), await client.receive_json()]
    assert sorted(event["event"] for event in notifications) == [
        (dt_util.now().date() - timedelta(days=1)).isoformat(),
        dt_util.now().date().isoformat(),
        (dt_util.now().date() + timedelta(days=1)).isoformat(),
    ]
    await client.send_json_auto_id({"type": "unsubscribe_events", "subscription": response["id"]})
    assert (await client.receive_json())["success"]


@pytest.mark.parametrize(
    "request_",
    [
        pytest.param({"type": "route_timeline/day", "date": "2025-10-26"}, id="day"),
        pytest.param({"type": "route_timeline/days", "start": "2025-10-25", "end": "2025-10-26"}, id="days"),
        pytest.param({"type": "route_timeline/summary", "start": "2025-10-25", "end": "2025-10-26"}, id="summary"),
        pytest.param({"type": "route_timeline/subscribe"}, id="subscribe"),
    ],
)
async def test_permissions(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    hass_read_only_access_token: str,
    request_: dict[str, str],
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id(request_)
    assert (await client.receive_json())["error"]["code"] == "unauthorized"


async def test_cache(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    reads = mocker.spy(history, "get_significant_states")
    query = {"type": "route_timeline/day", "date": dt_util.now().date().isoformat()}
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"] == {"person.demo": [], "device_tracker.demo_van": []}
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"] == {"person.demo": [], "device_tracker.demo_van": []}
    await hass.services.async_call("recorder", "enable", blocking=True)
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"] == {"person.demo": [], "device_tracker.demo_van": []}
    assert reads.call_count == 1
    hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 5})
    freezer.tick(700)
    hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 5, "gps_accuracy": 15})
    await hass.async_block_till_done()
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"]["person.demo"][0]["center"] == [5, 1]
    assert set(reads.call_args.args[3]) == {"person.demo", "sensor.mode", "sensor.label"}
    hass.states.async_set("zone.demo", "0", {"latitude": 1, "longitude": 5, "radius": 80, "friendly_name": "Park"})
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"]["person.demo"][0]["zone"] == "Park"


async def test_change_during_read(hass: HomeAssistant, client: MockHAClientWebSocket, mocker: MockerFixture) -> None:
    drained = route_history.drained

    async def change_position(instance: HomeAssistant) -> None:
        block.side_effect = drained
        hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 3})
        await drained(instance)

    reads = mocker.spy(history, "get_significant_states")
    block = mocker.patch.object(route_history, "drained", autospec=True, side_effect=change_position)
    query = {"type": "route_timeline/day", "date": dt_util.now().date().isoformat()}
    await client.send_json_auto_id(dict(query))
    first = await client.receive_json()
    await client.send_json_auto_id(dict(query))
    second = await client.receive_json()
    assert [first["result"], second["result"]] == [
        {"person.demo": [], "device_tracker.demo_van": []},
        {"person.demo": [], "device_tracker.demo_van": []},
    ]
    assert reads.call_count == len([first, second])


async def test_change_during_read_of_older_day(
    hass: HomeAssistant, client: MockHAClientWebSocket, mocker: MockerFixture
) -> None:
    drained = route_history.drained

    async def change_position(instance: HomeAssistant) -> None:
        block.side_effect = drained
        hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 3})
        await drained(instance)

    reads = mocker.spy(history, "get_significant_states")
    block = mocker.patch.object(route_history, "drained", autospec=True, side_effect=change_position)
    query = {"type": "route_timeline/day", "date": (dt_util.now().date() - timedelta(days=5)).isoformat()}
    for _ in range(2):
        await client.send_json_auto_id(dict(query))
        assert (await client.receive_json())["success"]
    assert reads.call_count == 1


@pytest.mark.parametrize(
    ("selected", "hours"),
    [pytest.param(date(2025, 3, 30), 23, id="spring"), pytest.param(date(2025, 10, 26), 25, id="autumn")],
)
async def test_local_day(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, selected: date, hours: int
) -> None:
    await hass.config.async_set_time_zone("Europe/Paris")
    freezer.move_to(dt_util.start_of_local_day(selected) - timedelta(hours=2))
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    for _ in range(hours + 4):
        freezer.tick(3600)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    await hass.async_block_till_done()
    ((start, end, _),) = await stops(client, selected)
    assert (start, end - start) == (dt_util.start_of_local_day(selected).timestamp(), hours * 3600)


async def test_card(hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry) -> None:
    www = Path(route_timeline.__file__).parent / "www"
    version = json.loads((www.parent / "manifest.json").read_text())["version"]
    module = f"/route_timeline/route-timeline-card.js?v={version}"
    assert module in hass.data[DATA_EXTRA_MODULE_URL].urls
    async with client.client.get(module) as response:
        assert (await response.read(), "Cache-Control" in response.headers, response.headers["Content-Encoding"]) == (
            (www / "route-timeline-card.js").read_bytes(),
            False,
            "gzip",
        )
    chunks = sorted((www / "assets").glob("*.js"))
    assert [chunk.name.split("-")[0] for chunk in chunks] == ["gpx", "maplibre", "maplibre"]
    # MapLibre's stylesheet loads with its chunk, not with the module every dashboard page loads.
    # The worker chunk is named maplibre-gl-worker-<hash>, so the library chunk has the shorter name.
    library = min((chunk for chunk in chunks if chunk.name.startswith("maplibre")), key=lambda chunk: len(chunk.name))
    assert [b".maplibregl-ctrl-icon" in path.read_bytes() for path in [www / "route-timeline-card.js", library]] == [
        False,
        True,
    ]
    for chunk in chunks:
        async with client.client.get(f"/route_timeline/assets/{chunk.name}") as response:
            assert (await response.read(), response.headers["Cache-Control"], response.headers["Content-Encoding"]) == (
                chunk.read_bytes(),
                "public, max-age=2678400",
                "gzip",
            )
    assert await hass.config_entries.async_unload(integration.entry_id)
    assert module not in hass.data[DATA_EXTRA_MODULE_URL].urls


async def test_reconfigure(hass: HomeAssistant, integration: ConfigEntry) -> None:
    flow = await hass.config_entries.flow.async_init(
        "route_timeline", context={"source": "reconfigure", "entry_id": integration.entry_id}
    )
    assert (schema := flow["data_schema"]) is not None
    assert "tracks" not in schema.schema
    settings = {"radius_m": 40, "minimum_minutes": 3, "accuracy_m": 0, "speed_kmh": 0}
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], settings)
    await hass.async_block_till_done()
    assert (result["reason"], dict(integration.data), len(integration.subentries)) == (
        "reconfigure_successful",
        settings,
        2,
    )


async def test_add_track(hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry) -> None:
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    response = await client.receive_json()
    flow = await hass.config_entries.subentries.async_init((integration.entry_id, "track"), context={"source": "user"})
    result = await hass.config_entries.subentries.async_configure(flow["flow_id"], {"entity": "person.second"})
    assert result["type"] == FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    assert await client.receive_json() == {"type": "event", "event": "*", "id": response["id"]}
    await client.send_json_auto_id({"type": "route_timeline/day", "date": "2025-10-26"})
    assert (await client.receive_json())["result"] == {
        "person.demo": [],
        "device_tracker.demo_van": [],
        "person.second": [],
    }


async def test_duplicate_track(hass: HomeAssistant, integration: ConfigEntry) -> None:
    flow = await hass.config_entries.subentries.async_init((integration.entry_id, "track"), context={"source": "user"})
    result = await hass.config_entries.subentries.async_configure(flow["flow_id"], {"entity": "person.demo"})
    assert result["errors"] == {"base": "duplicate_track"}


async def test_edit_track(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    track = next(entry for entry in integration.subentries.values() if entry.unique_id == "person.demo")
    flow = await hass.config_entries.subentries.async_init(
        (integration.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    assert (schema := flow["data_schema"]) is not None
    assert "entity" not in schema.schema
    result = await hass.config_entries.subentries.async_configure(flow["flow_id"], {"activity": "sensor.other"})
    await hass.async_block_till_done()
    # Without a translation domain the abort shows the integration's own "Track updated." text.
    assert (result["reason"], "translation_domain" in result, dict(integration.subentries[track.subentry_id].data)) == (
        "reconfigure_successful",
        False,
        {"entity": "person.demo", "activity": "sensor.other", "expose": False},
    )
    hass.states.async_set("sensor.other", "Bike")
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(60)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    assert [row["activity"] for row in (await client.receive_json())["result"]["person.demo"]] == ["Bike"]


async def test_ride_in_a_car_with_its_own_stop_rules(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    await edit_track(
        hass, integration, "device_tracker.demo_van", {"minimum_minutes": 30, "default_activity": "driving"}
    )
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    # Both ride together, stop for ten minutes, then ride on: too short a stop for the van's own minimum.
    for north in [0, 1, 2, 3, *[4] * 11, 5, 6, 7]:
        for entity in ("person.demo", "device_tracker.demo_van"):
            hass.states.async_set(entity, "away", {"longitude": 2, "latitude": 1 + north / 100})
        freezer.tick(60)
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    result = (await client.receive_json())["result"]
    rows = {
        entity: [(row.get("activity"), row.get("vehicle"), row.get("riders")) for row in result[entity]]
        for entity in result
    }
    ride = ("Driving", "device_tracker.demo_van", None)
    assert rows == {
        "person.demo": [ride, (None, None, None), ride],
        "device_tracker.demo_van": [("Driving", None, ["person.demo"])],
    }


async def edit_track(hass: HomeAssistant, integration: ConfigEntry, entity: str, stops: dict[str, str | float]) -> None:
    track = next(entry for entry in integration.subentries.values() if entry.unique_id == entity)
    flow = await hass.config_entries.subentries.async_init(
        (integration.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    await hass.config_entries.subentries.async_configure(flow["flow_id"], {"stops": stops})
    await hass.async_block_till_done()
    assert {key: integration.subentries[track.subentry_id].data[key] for key in stops} == stops


async def test_match_rides_on_a_copy_of_the_cached_day(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    integration: ConfigEntry,
    freezer: FrozenDateTimeFactory,
    mocker: MockerFixture,
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    await hass.async_block_till_done()
    today = dt_util.now().date()
    matched = route_history.link

    def reported_while_matching(snapshot: Snapshot, vehicles: set[str], *, defaulted: set[str]) -> Snapshot:
        # A tracker's report drops it from the day just cached on the event loop while the executor walks the day.
        cached = integration.runtime_data.days.cache.recorded[today]
        for entity in snapshot:
            cached.pop(entity, None)
        return matched(snapshot, vehicles, defaulted=defaulted)

    mocker.patch.object(route_history, "link", reported_while_matching)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": today.isoformat()})
    result = await client.receive_json()
    assert sorted(result["result"]) == ["device_tracker.demo_van", "person.demo"]
    assert integration.runtime_data.days.cache.recorded[today] == {}


async def test_car_names_every_rider_after_a_single_person_read(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    await edit_track(hass, integration, "device_tracker.demo_van", {"default_activity": "driving"})
    hass.config_entries.async_add_subentry(
        integration,
        ConfigSubentry(
            data=MappingProxyType({"entity": "person.guest"}),
            subentry_type="track",
            title="person.guest",
            unique_id="person.guest",
        ),
    )
    await hass.async_block_till_done()
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=8))
    stay = [1.0 + index % 2 / 100000 for index in range(15)]
    for latitude in (*stay, *[1 + step * 0.0015 for step in range(1, 11)], *[value + 0.015 for value in stay]):
        for entity in ("person.demo", "person.guest", "device_tracker.demo_van"):
            hass.states.async_set(entity, "away", {"latitude": latitude, "longitude": 2})
        freezer.tick(60)
    await hass.async_block_till_done()
    days = integration.runtime_data.days
    today = dt_util.now().date()
    # The person's read links the van with that person alone; the van's own read must not reuse it.
    await days.read([today], ["person.demo"])
    van = (await days.read([today], ["device_tracker.demo_van"]))[today]["device_tracker.demo_van"]
    assert [row.get("riders") for row in van if "activity" in row] == [["person.demo", "person.guest"]]


async def test_linked_day_is_reused(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, mocker: MockerFixture
) -> None:
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    await hass.async_block_till_done()
    today = dt_util.now().date()
    linked = mocker.spy(route_history, "link")
    for _ in range(2):
        await client.send_json_auto_id({"type": "route_timeline/day", "date": today.isoformat()})
        await client.receive_json()
    # Reads that do not keep their days, such as the places list, must not push the card's days out.
    older = [today - timedelta(days=offset) for offset in range(1, 63)]
    await integration.runtime_data.days.read(older, keep=False)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": today.isoformat()})
    await client.receive_json()
    assert linked.call_count == 1 + len(older)


async def test_ride_to_the_car_keeps_the_tracker_default(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    await edit_track(hass, integration, "device_tracker.demo_van", {"default_activity": "driving"})
    await edit_track(hass, integration, "person.demo", {"default_activity": "walking"})
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    # A 15-minute dash at 20 km/h to the parked van, then a ten-minute ride in it, all in one trip of the person. Its
    # speed alone would call the dash a drive.
    parked = 1 + 15 * 330 / 111195
    for minute in range(25):
        north = min(minute, 15) * 330 / 111195 + max(0, minute - 15) * 1000 / 111195
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1 + north})
        hass.states.async_set("device_tracker.demo_van", "away", {"longitude": 2, "latitude": max(parked, 1 + north)})
        freezer.tick(60)
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    result = (await client.receive_json())["result"]
    assert [(row.get("activity"), row.get("vehicle")) for row in result["person.demo"]] == [
        ("Walking", None),
        ("Driving", "device_tracker.demo_van"),
    ]


async def test_track_stay_radius(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, freezer: FrozenDateTimeFactory
) -> None:
    await edit_track(hass, integration, "device_tracker.demo_van", {"radius_m": 20})
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    # Both trackers wobble 45 m back and forth: inside the integration's radius, outside the van's.
    for minute in range(20):
        for entity in ("person.demo", "device_tracker.demo_van"):
            hass.states.async_set(entity, "away", {"longitude": 2, "latitude": 1 + minute % 2 * 0.0004})
        freezer.tick(60)
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    result = (await client.receive_json())["result"]
    assert [("path" in row) for row in result["person.demo"]] == [False]
    assert any("path" in row for row in result["device_tracker.demo_van"])


async def test_new_entry_rejects_empty_fields(hass: HomeAssistant, integration: ConfigEntry) -> None:
    # The form's schema rejects an empty field, so a track never stores the text "None".
    await hass.config_entries.async_remove(integration.entry_id)
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    with pytest.raises(InvalidData):
        await hass.config_entries.flow.async_configure(
            flow["flow_id"], {"tracks": [{"entity": "person.demo", "activity": None}]}
        )


async def test_remove_track(hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry) -> None:
    track = next(entry for entry in integration.subentries.values() if entry.unique_id == "device_tracker.demo_van")
    hass.config_entries.async_remove_subentry(integration, track.subentry_id)
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": "2025-10-26"})
    assert (await client.receive_json())["result"] == {"person.demo": []}


@pytest.mark.parametrize(
    ("data", "error"),
    [
        pytest.param({"tracks": []}, "missing_track", id="empty"),
        pytest.param({"tracks": [{"entity": "person.demo"}] * 2}, "duplicate_track", id="duplicate"),
        pytest.param(
            {"tracks": [{"entity": "person.demo"}], "activity_minutes": {"name": "Walk", "minutes": 4}},
            "invalid_activity",
            id="invalid",
        ),
    ],
)
async def test_invalid_setup(
    hass: HomeAssistant,
    integration: ConfigEntry,
    data: dict[str, list[dict[str, str]] | dict[str, str | int]],
    error: str,
) -> None:
    await hass.config_entries.async_remove(integration.entry_id)
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], data)
    assert result["errors"] == {"base": error}


async def test_invalid_settings(hass: HomeAssistant, integration: ConfigEntry) -> None:
    flow = await hass.config_entries.flow.async_init(
        "route_timeline", context={"source": "reconfigure", "entry_id": integration.entry_id}
    )
    result = await hass.config_entries.flow.async_configure(
        flow["flow_id"], {"activity_minutes": {"name": "Walk", "minutes": 4}}
    )
    assert result["errors"] == {"base": "invalid_activity"}


# The shape of an entry created by release 0.1.1.
_V1_TRACKS: Final[list[dict[str, str]]] = [
    {"activity": "sensor.a_activity", "entity": "person.a", "places": "sensor.places_a"},
    {"entity": "device_tracker.car", "places": "sensor.places_car"},
]
_V1_SETTINGS: Final[dict[str, float | list[dict[str, str | int]]]] = {
    "accuracy_m": 100.0,
    "activity_minutes": [{"minutes": 10, "name": "Walking"}],
    "minimum_minutes": 5.0,
    "radius_m": 150.0,
    "speed_kmh": 300.0,
}


async def test_migrate_tracks_to_subentries(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, hass_storage: dict[str, Stored]
) -> None:
    await hass.config_entries.async_remove(integration.entry_id)
    entry = MockConfigEntry(domain="route_timeline", version=1, data={**_V1_SETTINGS, "tracks": _V1_TRACKS})
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    tracks = sorted(
        (track.subentry_type, track.unique_id, track.title, dict(track.data)) for track in entry.subentries.values()
    )
    assert (entry.version, dict(entry.data), tracks, hass_storage["route_timeline.v1_entry"]["data"]) == (
        2,
        _V1_SETTINGS,
        [
            ("track", "device_tracker.car", "device_tracker.car", _V1_TRACKS[1]),
            ("track", "person.a", "person.a", _V1_TRACKS[0]),
        ],
        {**_V1_SETTINGS, "tracks": _V1_TRACKS},
    )
    await client.send_json_auto_id({"type": "route_timeline/day", "date": "2025-10-26"})
    assert (await client.receive_json())["result"] == {"person.a": [], "device_tracker.car": []}
    await hass.config_entries.async_remove(entry.entry_id)
    assert "route_timeline.v1_entry" not in hass_storage


async def test_newer_entry_is_not_migrated(hass: HomeAssistant, integration: ConfigEntry) -> None:
    await hass.config_entries.async_remove(integration.entry_id)
    entry = MockConfigEntry(domain="route_timeline", version=3, data={})
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.MIGRATION_ERROR


@pytest.mark.parametrize(
    "message",
    [
        pytest.param({"type": "route_timeline/day", "date": "2025-01-01"}, id="day"),
        pytest.param({"type": "route_timeline/days", "start": "2025-01-01", "end": "2025-01-02"}, id="days"),
        pytest.param({"type": "route_timeline/summary", "start": "2025-01-01", "end": "2025-01-02"}, id="summary"),
        pytest.param({"type": "route_timeline/subscribe"}, id="subscribe"),
        pytest.param({"type": "route_timeline/bounds"}, id="bounds"),
        pytest.param({"type": "route_timeline/places"}, id="places"),
    ],
)
async def test_unloaded(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, message: dict[str, str]
) -> None:
    assert await hass.config_entries.async_unload(integration.entry_id)
    await client.send_json_auto_id(message)
    assert (await client.receive_json())["error"]["code"] == "not_loaded"


async def test_range_matches_single_days(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    start = dt_util.start_of_local_day() - timedelta(days=2)
    freezer.move_to(start + timedelta(hours=8))
    for hour in range(0, 60, 3):
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1 + (hour // 12) / 100})
        hass.states.async_set("device_tracker.demo_van", "away", {"longitude": 3, "latitude": 1 + hour / 1000})
        freezer.tick(3 * 3600)
    await hass.async_block_till_done()
    selected = [(start + timedelta(days=offset)).date().isoformat() for offset in range(3)]
    singles = {}
    for date_ in selected:
        await client.send_json_auto_id({"type": "route_timeline/day", "date": date_})
        singles[date_] = (await client.receive_json())["result"]
    assert all(singles[date_]["person.demo"] and singles[date_]["device_tracker.demo_van"] for date_ in selected)
    await hass.config_entries.async_reload(hass.config_entries.async_entries("route_timeline")[0].entry_id)
    await client.send_json_auto_id({"type": "route_timeline/days", "start": selected[0], "end": selected[-1]})
    assert (await client.receive_json())["result"] == singles


async def test_range_reads_like_single_days(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    start = dt_util.start_of_local_day() - timedelta(days=7)
    freezer.move_to(start)
    for step, label in enumerate(["Cabin"] * 26 + ["Lodge"] * 23):
        hass.states.async_set("sensor.label", label)
        drift = step / 1_000_000
        hass.states.async_set("person.demo", "away", {"longitude": 2 + drift, "latitude": 1 + drift})
        freezer.tick(3 * 3600)
    await hass.async_block_till_done()
    selected = (start + timedelta(days=3)).date().isoformat()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected})
    single = (await client.receive_json())["result"]
    await hass.config_entries.async_reload(hass.config_entries.async_entries("route_timeline")[0].entry_id)
    range_ = {"start": start.date().isoformat(), "end": (start + timedelta(days=5)).date().isoformat()}
    await client.send_json_auto_id({"type": "route_timeline/days", **range_})
    assert (await client.receive_json())["result"][selected] == single


async def test_row_at_a_padded_bound(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    selected = dt_util.now().date() - timedelta(days=2)
    lower = dt_util.start_of_local_day(selected - timedelta(days=1))
    freezer.move_to(lower - timedelta(hours=4))
    hass.states.async_set("sensor.label", "Cabin")
    for hour, label in zip(range(-3, 61), ["Cabin"] * 3 + ["Lodge"] * 61, strict=True):
        freezer.move_to(lower + timedelta(hours=hour))
        hass.states.async_set("sensor.label", label)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    freezer.tick(600)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected.isoformat()})
    single = (await client.receive_json())["result"]
    await hass.config_entries.async_reload(hass.config_entries.async_entries("route_timeline")[0].entry_id)
    span = {"start": (selected - timedelta(days=1)).isoformat(), "end": selected.isoformat()}
    await client.send_json_auto_id({"type": "route_timeline/days", **span})
    assert ((await client.receive_json())["result"][selected.isoformat()], single["person.demo"][0]["place"]) == (
        single,
        "Lodge",
    )


async def test_report_during_unload(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, Stored],
    integration: ConfigEntry,
    mocker: MockerFixture,
) -> None:
    save = Store.async_save

    async def report_while_saving(store: Store[Stored], data: Stored) -> None:
        await save(store, data)
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})

    mocker.patch.object(Store, "async_save", report_while_saving)
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    await hass.config_entries.async_remove(integration.entry_id)
    freezer.tick(61)
    async_fire_time_changed(hass)
    await hass.async_block_till_done()
    assert "route_timeline.reports" not in hass_storage


async def test_restart_spans_saved_until_removal(
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    hass_storage: dict[str, dict[str, dict[str, dict[str, list[float]]]]],
    integration: ConfigEntry,
) -> None:
    for _ in range(4):
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
        freezer.tick(30)
        async_fire_time_changed(hass)
        await hass.async_block_till_done()
    saved = set(hass_storage["route_timeline.reports"]["data"]["current"])
    await hass.config_entries.async_remove(integration.entry_id)
    assert (saved, "route_timeline.reports" in hass_storage) == ({"person.demo"}, False)


@pytest.mark.parametrize(
    ("kind", "start", "end"),
    [
        pytest.param("days", "2025-01-02", "2025-01-01", id="reversed"),
        pytest.param("days", "2025-01-01", "2025-02-01", id="long"),
        pytest.param("summary", "2025-01-01", "2025-02-12", id="summary-long"),
    ],
)
async def test_range_limits(client: MockHAClientWebSocket, kind: str, start: str, end: str) -> None:
    await client.send_json_auto_id({"type": f"route_timeline/{kind}", "start": start, "end": end})
    assert (await client.receive_json())["error"]["code"] == "invalid_format"


async def test_summary_totals_each_day(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    start = dt_util.start_of_local_day() - timedelta(days=2)
    freezer.move_to(start + timedelta(hours=8))
    for hour in range(0, 60, 3):
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1 + (hour // 12) / 100})
        freezer.tick(3 * 3600)
    await hass.async_block_till_done()
    selected = [(start + timedelta(days=offset)).date().isoformat() for offset in range(-30, 12)]
    await client.send_json_auto_id({"type": "route_timeline/days", "start": selected[30], "end": selected[32]})
    days = (await client.receive_json())["result"]
    await client.send_json_auto_id({"type": "route_timeline/summary", "start": selected[0], "end": selected[-1]})
    summary = (await client.receive_json())["result"]
    today = dt_util.now().date().isoformat()
    assert list(summary) == [when for when in selected if when <= today]
    await client.send_json_auto_id({"type": "route_timeline/summary", "start": selected[-2], "end": selected[-1]})
    assert (await client.receive_json())["result"] == {}
    assert summary[selected[0]] == {
        "person.demo": {"distance_m": 0, "trips": 0, "stays": 0},
        "device_tracker.demo_van": {"distance_m": 0, "trips": 0, "stays": 0},
    }
    for when in selected[30:33]:
        segments = days[when]["person.demo"]
        routes = [segment for segment in segments if "path" in segment]
        assert summary[when]["person.demo"] == {
            "distance_m": pytest.approx(sum(route["distance_m"] for route in routes)),
            "trips": len(routes),
            "stays": len(segments) - len(routes),
        }
    assert sum(summary[when]["person.demo"]["trips"] for when in summary) > 0


async def test_overnight_distance(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    start = dt_util.start_of_local_day()
    freezer.move_to(start + timedelta(hours=17))
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(8 * 3600)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": start.date().isoformat()})
    evening = (await client.receive_json())["result"]["person.demo"]
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    morning = (await client.receive_json())["result"]["person.demo"]
    assert [row["distance_m"] for row in evening + morning] == pytest.approx([972.96, 138.99], abs=0.1)


@pytest.mark.parametrize("queue", [pytest.param((0, 1), id="done"), pytest.param((1, 3), id="pending")])
async def test_purge_history(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    freezer: FrozenDateTimeFactory,
    mocker: MockerFixture,
    queue: tuple[int, int],
) -> None:
    backlog, reads = queue
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=11))
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(60)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    freezer.tick(300)
    await hass.async_block_till_done()
    query = {"type": "route_timeline/day", "date": dt_util.now().date().isoformat()}
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"]["person.demo"][0]["distance_m"] == pytest.approx(1111.95, abs=0.1)
    await hass.services.async_call("recorder", "purge_entities", {"entity_id": "person.demo"}, blocking=True)
    await async_wait_purge_done(hass)
    # A purge that has not finished requeues itself, which keeps the recorder's queue nonempty.
    mocker.patch.object(type(get_instance(hass)), "backlog", new_callable=mocker.PropertyMock, return_value=backlog)
    spy = mocker.spy(history, "get_significant_states")
    for _ in range(3):
        await client.send_json_auto_id(dict(query))
        assert (await client.receive_json())["result"]["person.demo"] == []
    # Once the purge is done the result is stable again, so the first read is cached.
    assert spy.call_count == reads


async def test_stay_across_a_restart(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    integration: ConfigEntry,
) -> None:
    # Clock jumps close open websockets, and a new one only authenticates near the time its token was issued.
    now = dt_util.now()
    arrival = now - timedelta(hours=15)
    freezer.move_to(arrival)
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    while dt_util.now() + timedelta(hours=1) <= now:
        freezer.tick(3600)
        hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1})
    await hass.async_block_till_done()
    await hass.config_entries.async_reload(integration.entry_id)
    freezer.move_to(now)
    hass.states.async_set("person.demo", "home", {"longitude": 2, "latitude": 1}, force_update=True)
    await get_instance(hass).async_block_till_done()
    # After a restart the first row has no old state, so the recorder never writes the previous row's last report.
    with session_scope(hass=hass) as session:
        session.execute(
            update(States).where(States.last_updated_ts == arrival.timestamp()).values(last_reported_ts=None)
        )
    client = await hass_ws_client(hass)
    assert await stops(client, now.date()) == [
        (max(arrival, dt_util.start_of_local_day()).timestamp(), now.timestamp(), [2, 1])
    ]


async def test_translated_settings(hass: HomeAssistant) -> None:
    setup = await async_get_translations(hass, "hu", "config", {"route_timeline"})
    assert setup["component.route_timeline.config.step.user.title"] == "Útvonalak kiválasztása"
    fields = await async_get_translations(hass, "hu", "selector", {"route_timeline"})
    assert (
        fields["component.route_timeline.selector.tracks.fields.activity.name"],
        fields["component.route_timeline.selector.activity_minutes.fields.minutes.name"],
    ) == ("Tevékenység", "Legrövidebb megállás")
    assert fields["component.route_timeline.selector.default_activity.options.bike"] == "Kerékpár"
    tracks = await async_get_translations(hass, "hu", "config_subentries", {"route_timeline"})
    assert tracks["component.route_timeline.config_subentries.track.step.user.sections.stops.name"] == (
        "Útvonal szabályai (nem kötelező)"
    )


async def test_overnight_departure(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    start = dt_util.start_of_local_day()
    freezer.move_to(start + timedelta(hours=11, minutes=55))
    hass.states.async_set("person.demo", "away", {"longitude": 1, "latitude": 1})
    freezer.move_to(start + timedelta(hours=23, minutes=50))
    hass.states.async_set("person.demo", "away", {"longitude": 1, "latitude": 1, "gps_accuracy": 10})
    freezer.move_to(start + timedelta(days=1, minutes=10))
    hass.states.async_set("person.demo", "away", {"longitude": 1, "latitude": 1.003})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    stay, trip = (await client.receive_json())["result"]["person.demo"]
    assert (stay["start"], stay["end"], trip["distance_m"]) == (
        dt_util.start_of_local_day().timestamp(),
        trip["start"],
        pytest.approx(333.58, abs=0.01),
    )


@pytest.mark.parametrize("enable_nightly_purge", [pytest.param(True, id="scheduled")])
async def test_nightly_retention(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    recorder = get_instance(hass)
    now = dt_util.now()
    start = dt_util.start_of_local_day() - timedelta(days=recorder.keep_days, hours=1)
    freezer.move_to(start)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(60)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    freezer.move_to(now)
    client = await hass_ws_client(hass)
    query = {"type": "route_timeline/day", "date": start.date().isoformat()}
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"]["person.demo"][0]["distance_m"] == pytest.approx(1111.95, abs=0.1)
    purging = threading.Event()
    mocker.patch.object(purge, "purge_old_data", autospec=True, side_effect=slowed(purge.purge_old_data, purging, []))
    recorder.async_nightly_tasks(dt_util.now())
    # The recorder thread took the purge off its queue, so the queue is empty while the purge still runs.
    await hass.async_add_executor_job(purging.wait)
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["result"]["person.demo"] == []


async def test_zone_refresh_ignores_occupancy(hass: HomeAssistant, client: MockHAClientWebSocket) -> None:
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    response = await client.receive_json()
    attributes = {"latitude": 1, "longitude": 5, "radius": 80, "friendly_name": "Park"}
    hass.states.async_set("zone.park", "0", attributes)
    assert (await client.receive_json())["event"] == "*"
    hass.states.async_set("zone.park", "1", attributes)
    hass.states.async_set("zone.park", "1", {**attributes, "radius": 120})
    assert (await client.receive_json())["event"] == "*"
    hass.states.async_remove("zone.park")
    assert (await client.receive_json())["event"] == "*"
    await client.send_json_auto_id({"type": "unsubscribe_events", "subscription": response["id"]})
    assert (await client.receive_json())["success"]


# The card reads a day as soon as a change fires, which can be while the recorder's thread holds that change: taken
# off its queue but not yet in its session. The recorder lets the change go once the read queues its barrier, so a read
# that does not wait for the held change misses it.
async def test_read_while_the_recorder_holds_a_change(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, mocker: MockerFixture
) -> None:
    noon = dt_util.start_of_local_day() + timedelta(hours=12)
    freezer.move_to(noon)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(1800)
    await async_wait_recording_done(hass)
    convert = States.from_event
    holding, release = threading.Event(), threading.Event()

    def held(event: Event[EventStateChangedData]) -> States:
        holding.set()
        release.wait()
        return convert(event)

    recorder = get_instance(hass)
    queue = recorder.queue_task

    def queued(task: RecorderTask) -> None:
        queue(task)
        release.set()

    mocker.patch.object(States, "from_event", autospec=True, side_effect=held)
    mocker.patch.object(recorder, "queue_task", autospec=True, side_effect=queued)
    departure = dt_util.now().timestamp()
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_add_executor_job(holding.wait)
    freezer.tick(600)
    try:
        await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
        rows = (await client.receive_json())["result"]["person.demo"]
    finally:
        release.set()
    assert [(row["start"], row["end"], row["path"][-1]) for row in rows] == [(noon.timestamp(), departure, [2, 1.01])]


@pytest.mark.parametrize("departures", [pytest.param([], id="ongoing"), pytest.param([1.02], id="left")])
async def test_repeated_reports_extend_stop(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory, departures: list[float]
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(300)
    arrival = dt_util.now().timestamp()
    query = {"type": "route_timeline/day", "date": dt_util.now().date().isoformat()}
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await hass.async_block_till_done()
    await client.send_json_auto_id(dict(query))
    assert (await client.receive_json())["success"]
    for _ in range(3):
        freezer.tick(300)
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    for latitude in departures:
        freezer.tick(300)
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": latitude})
    await async_wait_recording_done(hass)
    await client.send_json_auto_id(dict(query))
    stays = [row for row in (await client.receive_json())["result"]["person.demo"] if "center" in row]
    assert [(stay["start"], stay["end"], stay["center"]) for stay in stays] == [
        (pytest.approx(arrival, abs=60), arrival + 900, [2, 1.01])
    ]


@pytest.mark.parametrize(
    "call",
    [
        pytest.param(("purge", {"keep_days": 2}), id="older-days"),
        pytest.param(("purge_entities", {"entity_id": "sensor.other"}), id="other-entity"),
        pytest.param(("purge_entities", {"domains": "light", "entity_globs": "sensor.other_*"}), id="other-filter"),
    ],
)
async def test_purge_keeps_unaffected_days_cached(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    freezer: FrozenDateTimeFactory,
    mocker: MockerFixture,
    call: tuple[str, dict[str, str | int]],
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    await hass.services.async_call("recorder", *call, blocking=True)
    await async_wait_purge_done(hass)
    reads = mocker.spy(history, "get_significant_states")
    query = {"type": "route_timeline/day", "date": dt_util.now().date().isoformat()}
    for _ in range(2):
        await client.send_json_auto_id(dict(query))
        assert (await client.receive_json())["success"]
    assert reads.call_count == 1


async def test_unusable_accuracy_reads_as_unknown(
    hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory
) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=8))
    hass.states.async_set("person.demo", "away", {"longitude": 1, "latitude": 1, "gps_accuracy": float("inf")})
    freezer.tick(3600)
    hass.states.async_set("person.demo", "away", {"longitude": 1, "latitude": 1.01, "gps_accuracy": float("nan")})
    await hass.async_block_till_done()
    await client.send_json_auto_id({"type": "route_timeline/day", "date": dt_util.now().date().isoformat()})
    # The recorder stores an infinite or undefined accuracy as null, so it reads as unknown and rounds safely.
    assert (await client.receive_json())["result"]["person.demo"][0]["accuracy"] == [0, 0]


async def test_frequent_places(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    integration: ConfigEntry,
    freezer: FrozenDateTimeFactory,
    mocker: MockerFixture,
) -> None:
    # Days are only cached while the recorder keeps them, so a long retention lets the shown day reach the cache.
    mocker.patch.object(get_instance(hass), "keep_days", 100)
    hass.states.async_set("zone.gym", "0", {"latitude": 1.1, "longitude": 2, "radius": 80, "friendly_name": "Gym"})
    today = dt_util.start_of_local_day()
    for days_ago in (12, 5, 4, 0):
        freezer.move_to(today - timedelta(days=days_ago) + timedelta(hours=8))
        hass.states.async_set("sensor.label", "Home")
        for _ in range(7):
            hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
            freezer.tick(600)
        for _ in range(7):
            hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.1})
            freezer.tick(600)
    await hass.async_block_till_done()
    shown = (today - timedelta(days=1)).date()
    await stops(client, shown)
    days = integration.runtime_data.days
    read = days.read
    release = asyncio.Event()

    async def held(selected: list[date], entities: None = None, *, keep: bool = True) -> dict[date, Snapshot]:
        await release.wait()
        return await read(selected, entities, keep=keep)

    fills = mocker.spy(integration, "async_create_background_task")
    mocker.patch.object(days, "read", autospec=True, side_effect=held)
    # Each request waits a few seconds for the fill; a second one leaves it running instead of starting another.
    answers = [await waited_places(client, freezer) for _ in range(2)]
    assert (answers, fills.call_count) == ([{"places": [], "complete": False}] * 2, 1)
    release.set()
    await hass.async_block_till_done(wait_background_tasks=True)
    recorded = mocker.spy(route_history, "_history")
    await stops(client, shown)
    await client.send_json_auto_id({"type": "route_timeline/places"})
    # Stops inside the gym zone are already named, so only home is offered.
    home = {"center": [2, 1], "radius": 75, "name": "Home", "visits": 4, "trackers": ["person.demo"]}
    assert ((await client.receive_json())["result"], recorded.call_count) == ({"places": [home], "complete": True}, 0)
    async_dispatcher_send(hass, CHANGED, dt_util.now().date().isoformat())
    await client.send_json_auto_id({"type": "route_timeline/places"})
    assert ((await client.receive_json())["result"], recorded.call_count) == ({"places": [home], "complete": True}, 1)
    # A change to every day, such as a purge, reads them all again.
    async_dispatcher_send(hass, CHANGED, "*")
    await client.send_json_auto_id({"type": "route_timeline/places"})
    assert ((await client.receive_json())["result"], recorded.call_count) == ({"places": [home], "complete": True}, 3)


async def waited_places(client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory) -> Answer:
    await client.send_json_auto_id({"type": "route_timeline/places"})
    reply = asyncio.ensure_future(client.receive_json())
    # The frozen clock drives the event loop, so the request's wait ends only as the clock moves.
    while not reply.done():
        freezer.tick(1)
        await asyncio.sleep(0)
    return reply.result()["result"]


async def test_frequent_places_answer_when_unloaded_mid_read(
    hass: HomeAssistant, client: MockHAClientWebSocket, integration: ConfigEntry, mocker: MockerFixture
) -> None:
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    await async_wait_recording_done(hass)
    started = asyncio.Event()

    async def stuck(*_: object, **__: object) -> bool:
        started.set()
        return await asyncio.Event().wait()

    mocker.patch.object(integration.runtime_data.days, "read", autospec=True, side_effect=stuck)
    await client.send_json_auto_id({"type": "route_timeline/places"})
    await started.wait()
    assert await hass.config_entries.async_unload(integration.entry_id)
    assert (await client.receive_json())["result"] == {"places": [], "complete": False}


@pytest.mark.parametrize("changed", [pytest.param("*", id="all"), pytest.param("today", id="day")])
async def test_frequent_places_read_a_changed_day_again(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    integration: ConfigEntry,
    mocker: MockerFixture,
    changed: str,
) -> None:
    for latitude in (1, 1.01, 1, 1.01, 1):
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": latitude})
    await async_wait_recording_done(hass)
    days = integration.runtime_data.days
    read = days.read

    async def changing(selected: list[date], entities: None = None, *, keep: bool) -> dict[date, Snapshot]:
        if reading.call_count == 1:
            async_dispatcher_send(hass, CHANGED, dt_util.now().date().isoformat() if changed == "today" else changed)
        return await read(selected, entities, keep=keep)

    reading = mocker.patch.object(days, "read", autospec=True, side_effect=changing)
    answers = []
    for _ in range(2):
        await client.send_json_auto_id({"type": "route_timeline/places"})
        answers.append((await client.receive_json())["result"]["complete"])
    assert answers == [False, True]


# Neither a place whose stops lie just outside a small zone nor one that mixes a zone's stops with outside ones is
# offered: both would put a second zone on top of the first.
@pytest.mark.parametrize(
    ("radius", "norths"),
    [pytest.param(30, (35, -35), id="center-inside"), pytest.param(80, (70, 100), id="stop-inside")],
)
async def test_frequent_places_leave_zones_out(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    freezer: FrozenDateTimeFactory,
    radius: int,
    norths: tuple[int, int],
) -> None:
    hass.states.async_set("zone.pin", "0", {"latitude": 1, "longitude": 2, "radius": radius, "friendly_name": "Pin"})
    today = dt_util.start_of_local_day()
    for days_ago, north in zip((2, 1), norths, strict=True):
        freezer.move_to(today - timedelta(days=days_ago) + timedelta(hours=8))
        for position in ((2, 1 + north / 111195), (2, 1 + days_ago / 2)):
            for _ in range(7):
                hass.states.async_set("person.demo", "away", {"longitude": position[0], "latitude": position[1]})
                freezer.tick(600)
    await async_wait_recording_done(hass)
    await client.send_json_auto_id({"type": "route_timeline/places"})
    assert (await client.receive_json())["result"] == {"places": [], "complete": True}


async def test_frequent_places_without_history(client: MockHAClientWebSocket) -> None:
    await client.send_json_auto_id({"type": "route_timeline/places"})
    assert (await client.receive_json())["result"] == {"places": [], "complete": True}
