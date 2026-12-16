from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from homeassistant.data_entry_flow import FlowResultType

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator


@pytest.fixture
def fixed_day(freezer: FrozenDateTimeFactory) -> None:
    # Tests place their data at points of "today", so the day they run on must not come from the wall clock. The
    # frozen clock also drives the event loop, and a jump hours ahead fires the websocket heartbeat with no client
    # reading the pong, which closes the connection: starting in the evening keeps today's noon behind the clock.
    freezer.move_to("2026-06-10T18:00:00-07:00")


@pytest.fixture
async def integration(hass: HomeAssistant) -> ConfigEntry:
    flow = await hass.config_entries.flow.async_init("route_timeline", context={"source": "user"})
    assert flow["type"] == FlowResultType.FORM
    result = await hass.config_entries.flow.async_configure(
        flow["flow_id"],
        {
            "tracks": [
                {"entity": "person.demo", "activity": "sensor.mode", "places": "sensor.label"},
                {"entity": "device_tracker.demo_van"},
            ],
            "activity_minutes": [{"name": "Bike", "minutes": 2}],
        },
    )
    await hass.async_block_till_done()
    assert result["type"] == FlowResultType.CREATE_ENTRY
    return result["result"]


@pytest.fixture
async def client(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> MockHAClientWebSocket:
    return await hass_ws_client(hass)
