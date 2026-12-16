from __future__ import annotations

import json
from datetime import timedelta
from typing import TYPE_CHECKING, Final, cast

import probatio as vol
import pytest
from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
from homeassistant.components.llm import async_get_tools
from homeassistant.core import Context
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import llm
from homeassistant.setup import async_setup_component
from homeassistant.util import dt as dt_util
from test_entry import edit_track

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.auth.models import User
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from homeassistant.util.json import JsonObjectType
    from pytest_mock import MockerFixture

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]


@pytest.fixture
def day(hass: HomeAssistant, freezer: FrozenDateTimeFactory) -> str:
    start = dt_util.start_of_local_day() - timedelta(days=1)
    freezer.move_to(start + timedelta(hours=8))
    hass.states.async_set(
        "zone.office", "0", {"latitude": 1.1, "longitude": 2, "radius": 100, "friendly_name": "Office"}
    )
    for latitude in (1.0, 1.1):
        for index in range(10):
            hass.states.async_set("person.demo", "home", {"latitude": latitude + index % 2 / 100000, "longitude": 2})
            freezer.tick(180)
        hass.states.async_set("sensor.mode", "Driving")
        for step in range(1, 11):
            hass.states.async_set("person.demo", "away", {"latitude": latitude + step / 100, "longitude": 2})
            freezer.tick(60)
        hass.states.async_set("sensor.mode", "Still")
    freezer.move_to(start + timedelta(days=1, hours=9))
    return start.date().isoformat()


async def test_get_timeline(hass: HomeAssistant, day: str, hass_admin_user: User) -> None:
    # A round trip through JSON shows the response is what scripts and templates receive.
    response = json.loads(
        json.dumps(
            await hass.services.async_call(
                "route_timeline",
                "get_timeline",
                {"start": day, "entity_id": ["person.demo"]},
                blocking=True,
                return_response=True,
                context=_context(hass_admin_user),
            )
        )
    )
    (result,) = response["days"]
    items = result["tracks"]["person.demo"]
    trips = [item for item in items if item["type"] == "trip"]
    assert (
        result["date"],
        [(item["zone"], round(item["latitude"], 3)) for item in items if item["type"] == "stay"],
        {item["activity"] for item in trips},
        sum(item["distance_km"] for item in trips),
    ) == (day, [(None, 1.0), ("Office", 1.1)], {"Driving"}, pytest.approx(22.2, abs=0.5))


def _context(user: User) -> Context:
    return Context(user_id=user.id)


async def test_get_timeline_links_a_ride_on_a_cold_cache(
    hass: HomeAssistant, integration: ConfigEntry, freezer: FrozenDateTimeFactory, hass_admin_user: User
) -> None:
    await edit_track(hass, integration, "device_tracker.demo_van", {"default_activity": "driving"})
    freezer.move_to(dt_util.start_of_local_day() + timedelta(hours=8))
    # A stay, ten minutes together at 10 km/h, and a stay: only the van's drive names the person's trip.
    stay = [1.0 + index % 2 / 100000 for index in range(15)]
    for latitude in (*stay, *[1 + step * 0.0015 for step in range(1, 11)], *[value + 0.015 for value in stay]):
        for entity in ("person.demo", "device_tracker.demo_van"):
            hass.states.async_set(entity, "away", {"latitude": latitude, "longitude": 2})
        freezer.tick(60)
    # Asking for the person alone, before anything read the van's day, must still link the ride.
    response = cast(
        "dict[str, list[dict[str, dict[str, list[dict[str, str]]]]]]",
        await hass.services.async_call(
            "route_timeline",
            "get_timeline",
            {"start": dt_util.now().date().isoformat(), "entity_id": ["person.demo"]},
            blocking=True,
            return_response=True,
            context=_context(hass_admin_user),
        ),
    )
    (result,) = response["days"]
    assert [item["activity"] for item in result["tracks"]["person.demo"] if item["type"] == "trip"] == ["Driving"]


async def test_get_timeline_needs_admin(hass: HomeAssistant, day: str, hass_read_only_user: User) -> None:
    with pytest.raises(Unauthorized):
        await hass.services.async_call(
            "route_timeline",
            "get_timeline",
            {"start": day},
            blocking=True,
            return_response=True,
            context=_context(hass_read_only_user),
        )


@pytest.mark.parametrize(
    ("data", "key"),
    [
        pytest.param({"start": "2025-01-02", "end": "2025-01-01"}, "invalid_range", id="backwards"),
        pytest.param({"start": "2025-01-01", "end": "2025-02-01"}, "invalid_range", id="too-long"),
        pytest.param({"start": "2025-01-01", "entity_id": ["person.other"]}, "unknown_track", id="unknown"),
    ],
)
async def test_get_timeline_rejects(hass: HomeAssistant, data: dict[str, str | list[str]], key: str) -> None:
    with pytest.raises(ServiceValidationError) as error:
        await hass.services.async_call("route_timeline", "get_timeline", data, blocking=True, return_response=True)
    assert error.value.translation_key == key


async def test_get_timeline_unloaded(hass: HomeAssistant, integration: ConfigEntry) -> None:
    assert await hass.config_entries.async_unload(integration.entry_id)
    with pytest.raises(ServiceValidationError) as error:
        await hass.services.async_call(
            "route_timeline", "get_timeline", {"start": "2025-01-01"}, blocking=True, return_response=True
        )
    assert error.value.translation_key == "not_loaded"


@pytest.mark.parametrize("start", ["0001-01-01", "9999-12-31"])
async def test_get_timeline_bounds(hass: HomeAssistant, start: str) -> None:
    with pytest.raises(vol.Invalid):
        await hass.services.async_call(
            "route_timeline", "get_timeline", {"start": start}, blocking=True, return_response=True
        )


async def test_get_timeline_month(hass: HomeAssistant) -> None:
    response = await hass.services.async_call(
        "route_timeline",
        "get_timeline",
        {"start": "2025-01-01", "end": "2025-01-31"},
        blocking=True,
        return_response=True,
    )
    assert response == {
        "days": [
            {"date": f"2025-01-{day:02d}", "tracks": {"person.demo": [], "device_tracker.demo_van": []}}
            for day in range(1, 32)
        ]
    }


async def test_tools_follow_exposure(hass: HomeAssistant, hass_admin_user: User) -> None:
    await _assist(hass)
    hidden = _tools(await _api(hass, hass_admin_user))
    hass.states.async_set("person.demo", "home", {"friendly_name": "Sam"})
    async_expose_entity(hass, "conversation", "person.demo", should_expose=True)
    other = await async_get_tools(hass, _llm_context(_context(hass_admin_user)), "other")
    shown = await _api(hass, hass_admin_user)
    assert (
        hidden,
        [tool for tool in other.tools if tool.integration == "route_timeline"],
        _tools(shown),
        _choices(shown),
    ) == (
        [],
        [],
        ["route_timeline__location_at", "route_timeline__summary"],
        ["Sam"],
    )


async def _assist(hass: HomeAssistant) -> None:
    assert await async_setup_component(hass, "homeassistant", {})
    assert await async_setup_component(hass, "llm", {})


def _tools(api: llm.APIInstance) -> list[str]:
    return sorted(tool.name for tool in api.tools if tool.integration == "route_timeline")


async def _api(hass: HomeAssistant, user: User) -> llm.APIInstance:
    return await llm.async_get_api(hass, "assist", _llm_context(_context(user)))


def _llm_context(context: Context) -> llm.LLMContext:
    return llm.LLMContext(platform="test", context=context, language="en", assistant="conversation", device_id=None)


def _choices(api: llm.APIInstance) -> list[str]:
    summary = next(tool for tool in api.tools if tool.name == "route_timeline__summary")
    return next(validator.container for key, validator in summary.parameters.schema.items() if key == "track")


async def test_tools_label_repeated_names(hass: HomeAssistant, hass_admin_user: User) -> None:
    await _assist(hass)
    for entity in ("person.demo", "device_tracker.demo_van"):
        hass.states.async_set(entity, "home", {"friendly_name": "Sam\nSmith"})
        async_expose_entity(hass, "conversation", entity, should_expose=True)
    assert _choices(await _api(hass, hass_admin_user)) == [
        "Sam Smith (device_tracker.demo_van)",
        "Sam Smith (person.demo)",
    ]


@pytest.mark.parametrize(
    ("clock", "expected"),
    [
        pytest.param("08:15", {"status": "staying", "zone": None, "place": None}, id="stay"),
        pytest.param("08:36", {"status": "moving", "activity": "Driving"}, id="trip"),
        pytest.param("08:48", {"status": "staying", "zone": "Office", "place": None}, id="zone"),
        pytest.param("20:00", {"status": "unknown"}, id="after"),
    ],
)
async def test_location_at(
    hass: HomeAssistant, day: str, hass_admin_user: User, clock: str, expected: dict[str, str | None]
) -> None:
    result = await _call(hass, _context(hass_admin_user), "route_timeline__location_at", {"time": f"{day}T{clock}"})
    assert ({key: value for key, value in result.data.items() if key not in {"start", "end"}}, result.error) == (
        expected,
        False,
    )


async def _call(hass: HomeAssistant, context: Context, tool: str, args: dict[str, str]) -> llm.ToolResult:
    await _assist(hass)
    hass.states.async_set("person.demo", "home", {"friendly_name": "Sam"})
    async_expose_entity(hass, "conversation", "person.demo", should_expose=True)
    api = await llm.async_get_api(hass, "assist", _llm_context(context))
    found = next(candidate for candidate in api.tools if candidate.name == tool)
    result = await found.async_call(
        hass, llm.ToolInput(tool_name=tool, tool_args={"track": "Sam", **args}), api.llm_context
    )
    assert isinstance(result, llm.ToolResult)
    # A round trip through JSON shows the answer is what the conversation agent receives.
    return llm.ToolResult(data=json.loads(json.dumps(result.data)), error=result.error)


async def test_location_at_boundary(hass: HomeAssistant, day: str, hass_admin_user: User) -> None:
    # The action gives exact times; a stay's end is where the next trip starts.
    response = cast(
        "dict[str, list[dict[str, dict[str, list[dict[str, str]]]]]]",
        await hass.services.async_call(
            "route_timeline",
            "get_timeline",
            {"start": day, "entity_id": ["person.demo"]},
            blocking=True,
            return_response=True,
            context=_context(hass_admin_user),
        ),
    )
    end = response["days"][0]["tracks"]["person.demo"][0]["end"]
    result = await _call(hass, _context(hass_admin_user), "route_timeline__location_at", {"time": end})
    assert result.data["status"] == "moving"


async def test_location_at_future(hass: HomeAssistant, hass_admin_user: User) -> None:
    later = (dt_util.now() + timedelta(hours=1)).isoformat()
    result = await _call(hass, _context(hass_admin_user), "route_timeline__location_at", {"time": later})
    assert (result.data, result.error) == ({"error": "That time is in the future."}, True)


async def test_location_at_across_midnight(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, hass_admin_user: User
) -> None:
    midnight = dt_util.start_of_local_day()
    freezer.move_to(midnight - timedelta(hours=1))
    for _ in range(40):
        hass.states.async_set("person.demo", "home", {"latitude": 1.0, "longitude": 2})
        freezer.tick(180)
    freezer.move_to(midnight + timedelta(hours=3))
    result = await _call(
        hass,
        _context(hass_admin_user),
        "route_timeline__location_at",
        {"time": (midnight + timedelta(minutes=30)).isoformat()},
    )
    assert (result.data["status"], result.data["start"]) == (
        "staying",
        (midnight - timedelta(hours=1)).isoformat(timespec="seconds"),
    )


async def test_location_at_cleans_names(hass: HomeAssistant, day: str, hass_admin_user: User) -> None:
    attributes = {"latitude": 1.1, "longitude": 2, "radius": 100}
    hass.states.async_set("zone.office", "0", {**attributes, "friendly_name": f"Office\n\x07ignore  all {'x' * 80}"})
    result = await _call(hass, _context(hass_admin_user), "route_timeline__location_at", {"time": f"{day}T08:48"})
    assert result.data["zone"] == f"Office ignore all {'x' * 46}"


async def test_tools_reject_unlisted_track(hass: HomeAssistant, day: str, hass_admin_user: User) -> None:
    await _assist(hass)
    hass.states.async_set("person.demo", "home", {"friendly_name": "Sam"})
    async_expose_entity(hass, "conversation", "person.demo", should_expose=True)
    api = await _api(hass, hass_admin_user)
    found = next(candidate for candidate in api.tools if candidate.name == "route_timeline__summary")
    tool_input = llm.ToolInput(tool_name=found.name, tool_args={"track": "Nobody", "start": day})
    with pytest.raises(vol.Invalid):
        await found.async_call(hass, tool_input, api.llm_context)


async def test_summary(hass: HomeAssistant, day: str, hass_admin_user: User, mocker: MockerFixture) -> None:
    result = await _call(hass, _context(hass_admin_user), "route_timeline__summary", {"start": day})
    assert result.data == {
        "distance_km": pytest.approx(22.2, abs=0.5),
        "driving_minutes": pytest.approx(20, abs=2),
        "days": [{"date": day, "distance_km": pytest.approx(22.2, abs=0.5), "driving_minutes": mocker.ANY}],
        "places": [
            {"name": "Office", "visits": 1, "minutes": mocker.ANY},
            {"name": None, "visits": 1, "minutes": mocker.ANY},
        ],
    }


@pytest.mark.parametrize(
    ("end", "expected"),
    [
        pytest.param("2024-12-31", {"error": "The range must cover 1 to 31 days."}, id="backwards"),
        pytest.param("2025-02-01", {"error": "The range must cover 1 to 31 days."}, id="too-long"),
        pytest.param("2025-01-31", {"distance_km": 0, "driving_minutes": 0, "days": [], "places": []}, id="month"),
    ],
)
async def test_summary_range(hass: HomeAssistant, hass_admin_user: User, end: str, expected: JsonObjectType) -> None:
    result = await _call(
        hass, _context(hass_admin_user), "route_timeline__summary", {"start": "2025-01-01", "end": end}
    )
    assert (result.data, result.error) == (expected, "error" in expected)


async def test_tools_need_admin(hass: HomeAssistant, day: str, hass_read_only_user: User) -> None:
    result = await _call(hass, _context(hass_read_only_user), "route_timeline__summary", {"start": day})
    assert (result.data, result.error) == ({"error": "Only administrators can read Route Timeline history."}, True)


async def test_tools_need_a_user(hass: HomeAssistant, day: str) -> None:
    result = await _call(hass, Context(), "route_timeline__summary", {"start": day})
    assert (result.data, result.error) == ({"error": "Only administrators can read Route Timeline history."}, True)
