from __future__ import annotations

from datetime import UTC, datetime
from types import MappingProxyType
from typing import TYPE_CHECKING, Final
from urllib.parse import parse_qs, urlsplit

import pytest
from aiohttp import ClientError
from homeassistant.config_entries import ConfigEntryState
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator

    _Mock = dict[str, ClientError | dict[str, list[str]]]

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("fixed_day", "recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]
_SEARCH: Final[str] = "https://photos.test:2283/api/search/metadata"
_OTHER: Final[str] = "http://other.test:2283/api/search/metadata"
_DAY: Final[MappingProxyType[str, str]] = MappingProxyType({
    "start": "2026-12-14T08:00:00+00:00",
    "end": "2026-12-15T08:00:00+00:00",
})


async def test_photos(client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker) -> None:
    items = [
        asset("a", 10, exifInfo={"latitude": 1.5, "longitude": 2.5}),
        asset("b", 11, type="VIDEO", exifInfo={}),
        asset("partner", 11, ownerId="someone"),
        asset("c", 12),
    ]
    aioclient_mock.post(_SEARCH, json={"assets": {"items": items, "nextPage": None}})
    result = (await request(client))["result"]

    assert [{key: value for key, value in photo.items() if key != "thumbnail"} for photo in result["photos"]] == [
        {
            "id": "a",
            "taken": at(10),
            "video": False,
            "link": "https://photos.test:2283/photos/a",
            "latitude": 1.5,
            "longitude": 2.5,
        },
        {"id": "b", "taken": at(11), "video": True, "link": "https://photos.test:2283/photos/b"},
        {"id": "c", "taken": at(12), "video": False, "link": "https://photos.test:2283/photos/c"},
    ]
    thumbnail = urlsplit(result["photos"][0]["thumbnail"])
    assert (thumbnail.path, set(parse_qs(thumbnail.query))) == ("/immich/owner/a/thumbnail/image/jpeg", {"authSig"})
    method, _, query, headers = aioclient_mock.mock_calls[0]
    assert (method, headers, query) == (
        "POST",
        {"x-api-key": "test-key"},
        {
            "takenAfter": _DAY["start"],
            "takenBefore": _DAY["end"],
            "withExif": True,
            "order": "asc",
            "visibility": "timeline",
            "size": 1000,
            "page": 1,
        },
    )


def asset(name: str, hour: int, **extra: str | dict[str, float]) -> dict[str, str | dict[str, float]]:
    return {
        "id": name,
        "type": "IMAGE",
        "ownerId": "owner",
        "fileCreatedAt": f"2026-12-14T{hour:02}:00:00.000Z",
    } | extra


async def request(client: MockHAClientWebSocket, **override: str) -> dict[str, dict]:
    await client.send_json_auto_id({"type": "route_timeline/photos", **_DAY, **override})
    return await client.receive_json()


def at(hour: int) -> float:
    return datetime(2026, 12, 14, hour, tzinfo=UTC).timestamp()


async def test_every_library(
    hass: HomeAssistant, client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker
) -> None:
    add_library(hass, "second", "other.test", ssl=False)
    aioclient_mock.post(_SEARCH, json={"assets": {"items": [asset("shared", 12), asset("a", 9)], "nextPage": None}})
    shared = asset("shared", 12, ownerId="second")
    aioclient_mock.post(
        _OTHER, json={"assets": {"items": [shared, asset("b", 10, ownerId="second")], "nextPage": None}}
    )
    photos = (await request(client))["result"]["photos"]
    assert [(photo["id"], photo["link"]) for photo in photos] == [
        ("a", "https://photos.test:2283/photos/a"),
        ("b", "http://other.test:2283/photos/b"),
        ("shared", "https://photos.test:2283/photos/shared"),
    ]


def add_library(hass: HomeAssistant, owner: str, host: str, *, ssl: bool) -> MockConfigEntry:
    library = MockConfigEntry(
        domain="immich",
        title=owner,
        unique_id=owner,
        data={"host": host, "port": 2283, "ssl": ssl, "verify_ssl": True, "api_key": "test-key"},
    )
    library.add_to_hass(hass)
    library.mock_state(hass, ConfigEntryState.LOADED)
    return library


async def test_one_library_down(
    hass: HomeAssistant,
    client: MockHAClientWebSocket,
    aioclient_mock: AiohttpClientMocker,
    caplog: pytest.LogCaptureFixture,
) -> None:
    add_library(hass, "second", "other.test", ssl=False)
    aioclient_mock.post(_SEARCH, json={"assets": {"items": [asset("a", 9)], "nextPage": None}})
    aioclient_mock.post(_OTHER, exc=TimeoutError())
    photos = (await request(client))["result"]["photos"]
    assert (
        [photo["id"] for photo in photos],
        "Immich library second did not answer: TimeoutError()" in caplog.text,
    ) == (
        ["a"],
        True,
    )


async def test_page_limit(
    client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker, caplog: pytest.LogCaptureFixture
) -> None:
    aioclient_mock.post(_SEARCH, json={"assets": {"items": [asset("a", 10)], "nextPage": "7"}})
    photos = (await request(client))["result"]["photos"]
    pages = [data["page"] for _, _, data, _ in aioclient_mock.mock_calls]
    assert (len(photos), pages, "has more photos" in caplog.text) == (1, [1] + [7] * 9, True)


@pytest.mark.parametrize(
    ("override", "error"),
    [
        pytest.param({"end": _DAY["start"]}, "invalid_format", id="empty"),
        pytest.param({"end": "2027-01-20T08:00:00+00:00"}, "invalid_format", id="too-long"),
    ],
)
async def test_invalid_range(client: MockHAClientWebSocket, override: dict[str, str], error: str) -> None:
    assert (await request(client, **override))["error"]["code"] == error


@pytest.mark.parametrize(
    ("mock", "message"),
    [
        pytest.param({"exc": ClientError("refused")}, "ClientError('refused')", id="refused"),
        pytest.param({"json": {"unexpected": []}}, "KeyError('assets')", id="other-shape"),
    ],
)
async def test_unreachable(
    client: MockHAClientWebSocket,
    aioclient_mock: AiohttpClientMocker,
    mock: _Mock,
    message: str,
) -> None:
    aioclient_mock.post(_SEARCH, **mock)
    assert (await request(client))["error"] == {"code": "unknown_error", "message": f"Immich did not answer: {message}"}


async def test_unexpected_failure(client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker) -> None:
    aioclient_mock.post(_SEARCH, exc=RuntimeError("bug"))
    assert (await request(client))["error"]["code"] == "unknown_error"


async def test_without_immich(hass: HomeAssistant, client: MockHAClientWebSocket, integration: MockConfigEntry) -> None:
    integration.mock_state(hass, ConfigEntryState.NOT_LOADED)
    assert (await request(client))["error"]["code"] == "not_found"


async def test_requires_admin(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_read_only_access_token: str
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await request(client))["error"]["code"] == "unauthorized"


@pytest.fixture
async def integration(hass: HomeAssistant, nightly_ran: None) -> AsyncIterator[MockConfigEntry]:  # ruff: ignore[unused-function-parameter]  # Requested so setup finds the run.
    immich = add_library(hass, "owner", "photos.test", ssl=True)
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {"tracks": [{"entity": "person.demo"}]})
    await hass.async_block_till_done()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    yield immich
    # Home Assistant unloads loaded entries at teardown, which would import the real Immich integration.
    for library in hass.config_entries.async_entries("immich"):
        assert isinstance(library, MockConfigEntry)
        library.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.fixture
async def client(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> MockHAClientWebSocket:
    return await hass_ws_client(hass)
