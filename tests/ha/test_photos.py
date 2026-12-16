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

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures("recorder_mock", "enable_custom_integrations", "integration"),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]
_SEARCH: Final[str] = "https://photos.test:2283/api/search/metadata"
_DAY: Final[MappingProxyType[str, str]] = MappingProxyType({
    "start": "2026-12-14T08:00:00+00:00",
    "end": "2026-12-15T08:00:00+00:00",
})


async def test_photos(client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker) -> None:
    items = [
        {
            "id": "a",
            "type": "IMAGE",
            "fileCreatedAt": "2026-12-14T10:00:00.000Z",
            "exifInfo": {"latitude": 1.5, "longitude": 2.5},
        },
        {"id": "b", "type": "VIDEO", "fileCreatedAt": "2026-12-14T11:00:00.000Z", "exifInfo": {}},
        {"id": "c", "type": "IMAGE", "fileCreatedAt": "2026-12-14T12:00:00.000Z"},
    ]
    aioclient_mock.post(_SEARCH, json={"assets": {"items": items, "nextPage": None}})
    result = (await request(client))["result"]

    assert result["link"] == "https://photos.test:2283"
    assert [{key: value for key, value in photo.items() if key != "thumbnail"} for photo in result["photos"]] == [
        {"id": "a", "taken": at(10), "video": False, "latitude": 1.5, "longitude": 2.5},
        {"id": "b", "taken": at(11), "video": True},
        {"id": "c", "taken": at(12), "video": False},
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
            "size": 250,
            "page": 1,
        },
    )


async def request(client: MockHAClientWebSocket, **override: str) -> dict[str, dict]:
    await client.send_json_auto_id({"type": "route_timeline/photos", **_DAY, **override})
    return await client.receive_json()


def at(hour: int) -> float:
    return datetime(2026, 12, 14, hour, tzinfo=UTC).timestamp()


async def test_page_limit(client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker) -> None:
    aioclient_mock.post(
        _SEARCH,
        json={
            "assets": {
                "items": [{"id": "a", "type": "IMAGE", "fileCreatedAt": "2026-12-14T10:00:00Z"}],
                "nextPage": "7",
            }
        },
    )
    photos = (await request(client))["result"]["photos"]
    assert (len(photos), [data["page"] for _, _, data, _ in aioclient_mock.mock_calls]) == (4, [1, 7, 7, 7])


@pytest.mark.parametrize(
    ("override", "error"),
    [
        pytest.param({"end": _DAY["start"]}, "invalid_format", id="empty"),
        pytest.param({"end": "2027-01-20T08:00:00+00:00"}, "invalid_format", id="too-long"),
    ],
)
async def test_invalid_range(client: MockHAClientWebSocket, override: dict[str, str], error: str) -> None:
    assert (await request(client, **override))["error"]["code"] == error


async def test_unreachable(client: MockHAClientWebSocket, aioclient_mock: AiohttpClientMocker) -> None:
    aioclient_mock.post(_SEARCH, exc=ClientError("refused"))
    assert (await request(client))["error"] == {"code": "unknown_error", "message": "Immich did not answer: refused"}


async def test_without_immich(hass: HomeAssistant, client: MockHAClientWebSocket, integration: MockConfigEntry) -> None:
    integration.mock_state(hass, ConfigEntryState.NOT_LOADED)
    assert (await request(client))["error"]["code"] == "not_found"


async def test_requires_admin(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, hass_read_only_access_token: str
) -> None:
    client = await hass_ws_client(hass, hass_read_only_access_token)
    assert (await request(client))["error"]["code"] == "unauthorized"


@pytest.fixture
async def integration(hass: HomeAssistant) -> AsyncIterator[MockConfigEntry]:
    immich = MockConfigEntry(
        domain="immich",
        unique_id="owner",
        data={"host": "photos.test", "port": 2283, "ssl": True, "verify_ssl": True, "api_key": "test-key"},
    )
    immich.add_to_hass(hass)
    immich.mock_state(hass, ConfigEntryState.LOADED)
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    result = await hass.config_entries.flow.async_configure(flow["flow_id"], {"tracks": [{"entity": "person.demo"}]})
    await hass.async_block_till_done()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    yield immich
    # Home Assistant unloads loaded entries at teardown, which would import the real Immich integration.
    immich.mock_state(hass, ConfigEntryState.NOT_LOADED)


@pytest.fixture
async def client(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> MockHAClientWebSocket:
    return await hass_ws_client(hass)
