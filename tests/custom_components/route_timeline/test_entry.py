from datetime import timedelta
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.components.recorder import get_instance, history
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator
    from pytest_mock import MockerFixture

pytestmark: Final[pytest.MarkDecorator] = pytest.mark.usefixtures(
    "recorder_mock", "enable_custom_integrations", "integration"
)


@pytest.fixture
async def integration(hass: HomeAssistant) -> None:
    config = {
        "route_timeline": {
            "tracks": {
                "person.demo": {"activity": "sensor.mode", "places": "sensor.label"},
                "device_tracker.demo_van": {},
            },
            "activity_minutes": {"Bike": 2},
        }
    }
    assert await async_setup_component(hass, "route_timeline", config)


@pytest.fixture
async def client(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> MockHAClientWebSocket:
    return await hass_ws_client(hass)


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
                "distance_m": pytest.approx(1111.95, abs=0.1),
            }
        ],
    }


async def test_live_update(hass: HomeAssistant, client: MockHAClientWebSocket, freezer: FrozenDateTimeFactory) -> None:
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=12))
    await client.send_json_auto_id({"type": "route_timeline/subscribe"})
    response = await client.receive_json()
    assert response["success"]
    hass.states.async_set("person.demo", "away")
    assert await client.receive_json() == {
        "type": "event",
        "id": response["id"],
        "event": dt_util.now().date().isoformat(),
    }
    await client.send_json_auto_id({"type": "unsubscribe_events", "subscription": response["id"]})
    assert (await client.receive_json())["success"]


async def test_permissions(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_read_only_access_token: str
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    await client.send_json_auto_id({"type": "route_timeline/day", "date": "2025-10-26"})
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
    recorder = get_instance(hass)
    sync = recorder.async_block_till_done

    async def change_position() -> None:
        hass.states.async_set("person.demo", "away", {"latitude": 1, "longitude": 3})
        await sync()

    reads = mocker.spy(history, "get_significant_states")
    mocker.patch.object(recorder, "async_block_till_done", autospec=True, side_effect=change_position)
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


@pytest.mark.parametrize(
    ("selected", "hours"), [pytest.param("2025-03-30", 23, id="spring"), pytest.param("2025-10-26", 25, id="autumn")]
)
async def test_local_day(
    hass: HomeAssistant, client: MockHAClientWebSocket, mocker: MockerFixture, selected: str, hours: int
) -> None:
    await hass.config.async_set_time_zone("Europe/Paris")
    reads = mocker.spy(history, "get_significant_states")
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected})
    assert (await client.receive_json())["success"]
    start, end = reads.call_args.args[1:3]
    assert end - start == timedelta(hours=hours + 12)
