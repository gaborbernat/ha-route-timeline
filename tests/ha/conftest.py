from __future__ import annotations

import tempfile
from pathlib import Path
from types import FunctionType, MappingProxyType
from typing import TYPE_CHECKING, Final

import pytest
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers.storage import STORAGE_DIR, Store
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.components.recorder.common import async_wait_recording_done

if TYPE_CHECKING:
    from collections.abc import AsyncIterator

    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.components.recorder import Recorder
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import MockHAClientWebSocket, WebSocketGenerator
    from pytest_mock import MockerFixture


@pytest.fixture
def fixed_day(freezer: FrozenDateTimeFactory) -> None:
    # Tests place their data at points of "today", so the day they run on must not come from the wall clock. The
    # frozen clock also drives the event loop, and a jump hours ahead fires the websocket heartbeat with no client
    # reading the pong, which closes the connection: starting in the evening keeps today's noon behind the clock.
    freezer.move_to("2026-06-10T18:00:00-07:00")


@pytest.fixture
async def old_history(
    recorder_mock: Recorder,  # ruff: ignore[unused-function-parameter]  # Requested so the recorder starts before hass.
    hass: HomeAssistant,
    freezer: FrozenDateTimeFactory,
    fixed_day: None,  # ruff: ignore[unused-function-parameter]  # Requested so today is fixed first.
) -> None:
    # A longer retention only helps days after the oldest recorded history, so record a tracker years back and drop
    # its state again, leaving it missing as the demo trackers are.
    now = dt_util.now()
    freezer.move_to("2023-06-01T12:00:00-07:00")
    hass.states.async_set("person.demo", "home")
    await async_wait_recording_done(hass)
    freezer.move_to(now)
    hass.states.async_remove("person.demo")
    await async_wait_recording_done(hass)


@pytest.fixture
def hass_config_dir(tmp_path: Path) -> str:
    # The archive finds its months by listing the storage folder, so each test gets a folder of its own.
    (tmp_path / STORAGE_DIR).mkdir()
    return str(tmp_path)


@pytest.fixture
def upload_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # File upload keeps one fixed folder in the system temp dir and empties it on start and stop, so test runs side by
    # side deleted each other's uploads.
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))


@pytest.fixture
def disk(hass_config_dir: str, hass_storage: dict[str, dict[str, str | int]], mocker: MockerFixture) -> Path:  # ruff: ignore[unused-function-parameter]  # Requested so its patches come first.
    # The archive sizes its months by their files, so these tests store on disk instead of in hass_storage.
    for name, method in _STORE.items():
        mocker.patch.object(Store, name, method)
    return Path(hass_config_dir) / STORAGE_DIR


@pytest.fixture
async def nightly_ran(hass: HomeAssistant) -> None:
    # As after the nightly run, so setting up does not start a catch-up over the recorder's days; the catch-up tests
    # set their own last run.
    await Store(hass, 1, "route_timeline.archive_runs").async_save({"last": dt_util.now().date().isoformat()})


@pytest.fixture
async def integration(hass: HomeAssistant, nightly_ran: None) -> AsyncIterator[ConfigEntry]:  # ruff: ignore[unused-function-parameter]  # Requested so setup finds the run.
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
    yield result["result"]
    # A test that moves the clock past 03:17 starts the nightly archive, and the recorder fixture shuts the recorder
    # down before Home Assistant stops, so the run has to finish first.
    await hass.async_block_till_done(wait_background_tasks=True)


@pytest.fixture
async def client(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> MockHAClientWebSocket:
    return await hass_ws_client(hass)


# Taken before any test replaces them with the in-memory storage mock.
_STORE: Final[MappingProxyType[str, FunctionType]] = MappingProxyType({
    name: getattr(Store, name) for name in ("_async_load", "_async_write_data", "async_remove")
})
