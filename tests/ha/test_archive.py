from __future__ import annotations

import math
import threading
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import date, datetime, timedelta
from functools import partial, wraps
from io import BytesIO
from pathlib import Path
from typing import TYPE_CHECKING, Final, NamedTuple, ParamSpec, TypeVar

import pytest
from aiohttp import FormData
from homeassistant.auth.const import GROUP_ID_ADMIN, GROUP_ID_READ_ONLY
from homeassistant.components.recorder import get_instance, history
from homeassistant.components.recorder.db_schema import RecorderRuns
from homeassistant.components.recorder.util import session_scope
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import Context
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import Unauthorized
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.storage import Store
from homeassistant.helpers.translation import async_get_translations
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import async_fire_time_changed
from pytest_homeassistant_custom_component.components.diagnostics import get_diagnostics_for_config_entry
from pytest_homeassistant_custom_component.components.recorder.common import async_wait_purge_done

from custom_components.route_timeline import history as days_module
from custom_components.route_timeline.importer import GPX_LIMIT_MB

if TYPE_CHECKING:
    from freezegun.api import FrozenDateTimeFactory
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant
    from pytest_homeassistant_custom_component.typing import (
        ClientSessionGenerator,
        MockHAClientWebSocket,
        WebSocketGenerator,
    )
    from pytest_mock import MockerFixture

pytestmark: Final[list[pytest.MarkDecorator]] = [
    pytest.mark.usefixtures(
        "fixed_day", "recorder_mock", "enable_custom_integrations", "disk", "upload_dir", "integration"
    ),
    pytest.mark.filterwarnings("ignore:It is recommended to use web.*:aiohttp.web_exceptions.NotAppKeyWarning"),
]
# Inside the default five years but outside a one year limit, whenever the tests run.
# The day fixed_day runs every test on.
_TODAY: Final[date] = date(2026, 6, 10)
_DAY: Final[date] = _TODAY.replace(year=_TODAY.year - 2, day=1)
_NEXT_MONTH: Final[date] = (_DAY + timedelta(days=31)).replace(day=1)


async def test_import(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    client: MockHAClientWebSocket,
    integration: ConfigEntry,
) -> None:
    assert await earliest(client) is None
    # A lone position two days later yields no stay or trip, so that day stays out of the archive.
    stray = (dt_util.start_of_local_day(_DAY + timedelta(days=2)), 3.0, 3.0)
    result = await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx([*commute(_DAY), stray]))
    assert (result["type"], result["reason"], result["description_placeholders"]) == (
        FlowResultType.ABORT,
        "imported",
        {"days": "1", "skipped": "0", "others": "0"},
    )
    expected = {
        "person.demo": [],
        "device_tracker.demo_van": [
            (clock(_DAY, 0), clock(_DAY, 20), "stay"),
            (clock(_DAY, 20), clock(_DAY, 30), "Walking"),
            (clock(_DAY, 30), clock(_DAY, 50), "stay"),
        ],
    }
    assert (await day(client, _DAY), await earliest(client)) == (expected, _DAY.isoformat())
    # Importing the same file again keeps the day as it was.
    again = await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx([*commute(_DAY), stray]))
    assert again["description_placeholders"]["days"] == "1"
    # A restart reads the month back from storage.
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert await day(client, _DAY) == expected


async def earliest(client: MockHAClientWebSocket) -> str | None:
    await client.send_json_auto_id({"type": "route_timeline/bounds"})
    return (await client.receive_json())["result"]["earliest"]


async def import_file(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, entry: ConfigEntry, entity: str, content: str
) -> dict:
    file_id = await upload(hass_client, "track.gpx", content)
    return await options(hass, entry, "import_history", {"entity": entity, "file": file_id})


async def upload(hass_client: ClientSessionGenerator, name: str, content: str) -> str:
    form = FormData()
    form.add_field("file", BytesIO(content.encode()), filename=name)
    response = await (await hass_client()).post("/api/file_upload", data=form)
    return (await response.json())["file_id"]


async def options(hass: HomeAssistant, entry: ConfigEntry, step: str, data: dict[str, str | float]) -> dict:
    flow = await hass.config_entries.options.async_init(entry.entry_id)
    assert flow["type"] == FlowResultType.MENU
    form = await hass.config_entries.options.async_configure(flow["flow_id"], {"next_step_id": step})
    assert form["type"] == FlowResultType.FORM
    result = dict(await hass.config_entries.options.async_configure(flow["flow_id"], data))
    # Saved options reload the entry in a task; until it finishes, commands answer not_loaded.
    await hass.async_block_till_done()
    return result


def gpx(points: list[tuple[datetime, float, float]]) -> str:
    rows = "".join(
        f'<trkpt lat="{lat}" lon="{lon}"><time>{when.isoformat()}</time></trkpt>' for when, lat, lon in points
    )
    return f'<gpx version="1.1" creator="test"><trk><trkseg>{rows}</trkseg></trk></gpx>'


def commute(selected: date) -> list[tuple[datetime, float, float]]:
    # Twenty minutes at home, ten minutes north, twenty minutes at work.
    start = dt_util.start_of_local_day(selected) + timedelta(hours=8)
    home = [(start + timedelta(minutes=minute), 1.0, 2.0) for minute in range(0, 21, 2)]
    trip = [(start + timedelta(minutes=20 + minute), 1.0 + minute / 1000, 2.0) for minute in range(1, 10)]
    return home + trip + [(start + timedelta(minutes=minute), 1.01, 2.0) for minute in range(30, 51, 2)]


def clock(selected: date, minutes: float) -> float:
    return (dt_util.start_of_local_day(selected) + timedelta(hours=8, minutes=minutes)).timestamp()


async def day(client: MockHAClientWebSocket, selected: date) -> dict[str, list[tuple[float, float, str | None]]]:
    await client.send_json_auto_id({"type": "route_timeline/day", "date": selected.isoformat()})
    snapshot = (await client.receive_json())["result"]
    return {
        entity: [(row["start"], row["end"], row.get("activity", "stay")) for row in rows]
        for entity, rows in snapshot.items()
    }


async def test_import_rejects_large_gpx(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, integration: ConfigEntry
) -> None:
    result = await import_file(hass, hass_client, integration, "person.demo", " " * (GPX_LIMIT_MB * 1_000_000 + 1))
    assert (result["errors"], result["description_placeholders"]) == ({"file": "too_large"}, {"limit": "10"})


async def test_import_rejects_unreadable_file(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, integration: ConfigEntry
) -> None:
    result = await import_file(hass, hass_client, integration, "person.demo", "<gpx")
    # The upload is deleted once read, so the form offers the tracker again but not the file.
    suggested = {str(key): (key.description or {}).get("suggested_value") for key in result["data_schema"].schema}
    assert (result["type"], result["errors"], suggested) == (
        FlowResultType.FORM,
        {"file": "invalid_file"},
        {"entity": "person.demo", "file": None},
    )


async def test_import_outside_retention(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    result = await import_file(hass, hass_client, integration, "person.demo", gpx(commute(date(2001, 6, 1))))
    assert result["description_placeholders"]["days"] == "0"
    assert await earliest(client) is None


async def test_recorder_wins_within_retention(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    hass_ws_client: WebSocketGenerator,
    freezer: FrozenDateTimeFactory,
    integration: ConfigEntry,
) -> None:
    now = dt_util.now()
    today = now.date()
    freezer.move_to(dt_util.start_of_local_day() + timedelta(minutes=30))
    hass.states.async_set("person.demo", "home", {"longitude": 5, "latitude": 5})
    freezer.tick(1800)
    hass.states.async_set("person.demo", "home", {"longitude": 5, "latitude": 5.0001})
    await get_instance(hass).async_block_till_done()
    freezer.move_to(now)
    client = await hass_ws_client(hass)
    recorded = await day(client, today)
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(today)))
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(today)))
    assert (recorded["person.demo"] != [], await day(client, today)) == (
        True,
        {
            "person.demo": recorded["person.demo"],
            "device_tracker.demo_van": [
                (clock(today, 0), clock(today, 20), "stay"),
                (clock(today, 20), clock(today, 30), "Walking"),
                (clock(today, 30), clock(today, 50), "stay"),
            ],
        },
    )


async def test_archive_outlives_purge(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator, freezer: FrozenDateTimeFactory
) -> None:
    now = dt_util.now()
    selected = now.date() - timedelta(days=3)
    freezer.move_to(dt_util.start_of_local_day(selected) + timedelta(hours=11))
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1})
    freezer.tick(60)
    hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": 1.01})
    await get_instance(hass).async_block_till_done()
    freezer.move_to(now)
    client = await hass_ws_client(hass)
    recorded = await day(client, selected)
    # The second night finds the day unchanged.
    for night in range(1, 3):
        await nightly(hass, dt_util.start_of_local_day(now.date() + timedelta(days=night)))
    await hass.services.async_call("recorder", "purge", {"keep_days": 1}, blocking=True)
    await async_wait_purge_done(hass)
    assert (recorded["person.demo"] != [], await day(client, selected)) == (True, recorded)
    assert await earliest(client) == selected.isoformat()


async def nightly(hass: HomeAssistant, midnight: datetime) -> None:
    async_fire_time_changed(hass, midnight + timedelta(hours=3, minutes=17))
    await hass.async_block_till_done(wait_background_tasks=True)


async def test_retention_limit(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    result = await options(hass, integration, "archive", {"archive_years": 1.0, "archive_mb": 200.0})
    assert (result["type"], integration.options) == (
        FlowResultType.CREATE_ENTRY,
        {"archive_years": 1, "archive_mb": 200},
    )
    # The saved limits apply again after a restart.
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert (await day(client, _DAY), await earliest(client)) == (
        {"person.demo": [], "device_tracker.demo_van": []},
        None,
    )


async def test_size_limit(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", laps(_DAY, 4))
    await import_file(hass, hass_client, integration, "person.demo", laps(_NEXT_MONTH, 1))
    assert await earliest(client) == _DAY.isoformat()
    await options(hass, integration, "archive", {"archive_years": 5, "archive_mb": 1})
    assert await earliest(client) == _NEXT_MONTH.isoformat()


def laps(first: date, count: int) -> str:
    # Ten hours a day circling a 200 m loop every five seconds, so each day stores a long path.
    points = []
    for offset in range(count):
        start = dt_util.start_of_local_day(first + timedelta(days=offset)) + timedelta(hours=8)
        points.extend(
            (start + timedelta(seconds=5 * step), 1 + math.sin(step / 10) / 1000, 2 + math.cos(step / 10) / 1000)
            for step in range(7200)
        )
    return gpx(points)


async def test_removal_deletes_archive(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, disk: Path, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    assert archived(disk) == [f"route_timeline.archive.{_DAY:%Y-%m}"]
    await hass.config_entries.async_remove(integration.entry_id)
    assert archived(disk) == []


def archived(disk: Path) -> list[str]:
    return sorted(path.name for path in disk.glob("route_timeline.archive.*"))


async def test_options_need_loaded_integration(hass: HomeAssistant, integration: ConfigEntry) -> None:
    assert await hass.config_entries.async_unload(integration.entry_id)
    result = await hass.config_entries.options.async_init(integration.entry_id)
    assert (result["type"], result["reason"]) == (FlowResultType.ABORT, "not_loaded")


async def test_translated_options(hass: HomeAssistant) -> None:
    strings = await async_get_translations(hass, "hu", "options", {"route_timeline"})
    assert strings["component.route_timeline.options.step.init.menu_options.import_history"] == "Előzmények importálása"


async def change_settings(hass: HomeAssistant, entry: ConfigEntry) -> None:
    flow = await hass.config_entries.flow.async_init(
        "route_timeline", context={"source": "reconfigure", "entry_id": entry.entry_id}
    )
    settings = {"radius_m": 120, "minimum_minutes": 10, "accuracy_m": 100, "speed_kmh": 300}
    await hass.config_entries.flow.async_configure(flow["flow_id"], settings)


async def change_track(hass: HomeAssistant, entry: ConfigEntry, changed: Mapping[str, str | Mapping[str, str]]) -> None:
    track = next(track for track in entry.subentries.values() if track.unique_id == "person.demo")
    flow = await hass.config_entries.subentries.async_init(
        (entry.entry_id, "track"), context={"source": "reconfigure", "subentry_id": track.subentry_id}
    )
    data = {key: value for key, value in track.data.items() if key != "entity"}
    await hass.config_entries.subentries.async_configure(flow["flow_id"], {**data, **changed})


@pytest.mark.parametrize(
    "change",
    [
        pytest.param(change_settings, id="stop-settings"),
        # The activity sensor names trips, and the place and vehicle sensors fill what the day stores.
        pytest.param(partial(change_track, changed={"activity": "sensor.other_mode"}), id="activity-sensor"),
        pytest.param(partial(change_track, changed={"places": "sensor.other_label"}), id="place-sensor"),
        pytest.param(partial(change_track, changed={"vehicle": {"odometer": "sensor.odometer"}}), id="vehicle-sensor"),
    ],
)
async def test_changed_settings_mark_archived_days(
    hass: HomeAssistant,
    hass_client: ClientSessionGenerator,
    client: MockHAClientWebSocket,
    integration: ConfigEntry,
    change: Callable[[HomeAssistant, ConfigEntry], Awaitable[None]],
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    query = {"type": "route_timeline/day", "date": _DAY.isoformat()}
    await client.send_json_auto_id(dict(query))
    before = [row.get("archived") for row in (await client.receive_json())["result"]["person.demo"]]
    await change(hass, integration)
    await hass.async_block_till_done()
    await client.send_json_auto_id(dict(query))
    after = [row.get("archived") for row in (await client.receive_json())["result"]["person.demo"]]
    assert (before, after) == ([None, None, None], ["stale", "stale", "stale"])


class Recording(NamedTuple):
    fixes: list[tuple[float, float]]
    # Recorder runs as hours from the day's start.
    runs: list[tuple[float, float]]


# A day the recorder held whole: a state from before it, and Home Assistant running through it. A part day, as the day
# Home Assistant was installed, starts with the first report and has no run before it.
_WHOLE: Final[Recording] = Recording([(-1, 1.0), (11, 1.0), (11.5, 1.01)], [(-1, 25)])
_PART: Final[Recording] = Recording([(11, 1.0), (11.5, 1.01)], [])
Importer = Callable[[str, str], Awaitable[dict]]
Purged = Callable[[Recording], Awaitable[date]]


@pytest.fixture
def import_track(hass: HomeAssistant, hass_client: ClientSessionGenerator, integration: ConfigEntry) -> Importer:
    return partial(import_file, hass, hass_client, integration)


@pytest.fixture
def purged_day(hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry) -> Purged:
    return partial(purged_recording, hass, freezer, integration)


async def purged_recording(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: ConfigEntry, recording: Recording
) -> date:
    # Records three days ago, archives it with the nightly run, then lets the recorder purge it.
    now = dt_util.now()
    selected = now.date() - timedelta(days=3)
    record(hass, freezer, selected, recording.fixes)
    await get_instance(hass).async_block_till_done()
    freezer.move_to(now)
    # The recorder stores its runs in UTC.
    midnight = dt_util.as_utc(dt_util.start_of_local_day(selected))

    def add_runs() -> None:
        with session_scope(hass=hass) as session:
            session.add_all(
                RecorderRuns(start=midnight + timedelta(hours=first), end=midnight + timedelta(hours=last))
                for first, last in recording.runs
            )

    await get_instance(hass).async_add_executor_job(add_runs)
    await nightly(hass, dt_util.start_of_local_day(now.date() + timedelta(days=1)))
    await hass.services.async_call("recorder", "purge", {"keep_days": 1}, blocking=True)
    await async_wait_purge_done(hass)
    assert entry.state is ConfigEntryState.LOADED
    return selected


def record(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, selected: date, fixes: list[tuple[float, float]]
) -> None:
    for hours, latitude in fixes:
        freezer.move_to(dt_util.start_of_local_day(selected) + timedelta(hours=hours))
        hass.states.async_set("person.demo", "away", {"longitude": 2, "latitude": latitude})


@pytest.mark.parametrize(
    ("recording", "expected"),
    [
        pytest.param(_WHOLE, ("0", "recorder"), id="whole-day"),
        # A restart leaves a few minutes between two runs.
        pytest.param(Recording(_WHOLE.fixes, [(-1, 10), (10.1, 25)]), ("0", "recorder"), id="restart"),
        pytest.param(_PART, ("1", "import"), id="installed"),
        pytest.param(Recording(_WHOLE.fixes, [(-1, 8), (13, 25)]), ("1", "import"), id="down-in-the-morning"),
        pytest.param(Recording(_PART.fixes, _WHOLE.runs), ("1", "import"), id="tracker-added"),
    ],
)
async def test_import_over_recorded_day(
    import_track: Importer,
    purged_day: Purged,
    integration: ConfigEntry,
    recording: Recording,
    expected: tuple[str, str],
) -> None:
    # Once the recorder purged a day it held whole, the archived recording is the only full copy, so an import must not
    # replace it. An import does replace a part day, which lacks the hours only the import has.
    selected = await purged_day(recording)
    kept = await import_track("person.demo", gpx(commute(selected)))
    archived = await integration.runtime_data.days.archive.get([selected])
    assert (kept["description_placeholders"]["days"], archived[selected]["person.demo"]["source"]) == expected


@pytest.mark.parametrize(
    ("recording", "source"),
    [pytest.param(_WHOLE, "recorder", id="whole-day"), pytest.param(_PART, "import", id="part-day")],
)
async def test_recorded_day_over_import(
    import_track: Importer, purged_day: Purged, integration: ConfigEntry, recording: Recording, source: str
) -> None:
    # A recording replaces an import only when the recorder held the whole day.
    selected = dt_util.now().date() - timedelta(days=3)
    await import_track("person.demo", gpx(commute(selected)))
    assert await purged_day(recording) == selected
    archived = await integration.runtime_data.days.archive.get([selected])
    assert archived[selected]["person.demo"]["source"] == source


async def test_import_replaces_import(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    selected = dt_util.now().date() - timedelta(days=3)
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(selected)))
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(selected)[:11]))
    assert (await day(client, selected))["device_tracker.demo_van"] == [
        (clock(selected, 0), clock(selected, 20), "stay")
    ]


async def test_restart_keeps_partly_purged_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry
) -> None:
    # After a restart only the recorder's retention tells which days it started purging.
    selected = await partly_purged(hass, freezer, integration, 10)
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert await first_stop(integration, selected) == stop(selected, 9)


async def partly_purged(hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: ConfigEntry, back: int) -> date:
    # Purges the morning of a day `back` days before tomorrow night, after that night archived the whole day.
    night = dt_util.now().date() + timedelta(days=1)
    selected = night - timedelta(days=back)
    record(hass, freezer, selected, [(9, 1.0), (9.5, 1.0), (15, 1.00001), (15.5, 1.00001)])
    await get_instance(hass).async_block_till_done()
    if back == get_instance(hass).keep_days:
        # Forget the reported days, so only the day the next purge starts on qualifies.
        assert await hass.config_entries.async_reload(entry.entry_id)
    freezer.move_to(dt_util.start_of_local_day(night) + timedelta(hours=3, minutes=17))
    await nightly(hass, dt_util.start_of_local_day(night))
    freezer.move_to(dt_util.start_of_local_day(night) + timedelta(hours=12))
    # The purge leaves the afternoon, so the recorder still computes a shorter stop for the day.
    await hass.services.async_call("recorder", "purge", {"keep_days": back}, blocking=True)
    await async_wait_purge_done(hass)
    return selected


async def first_stop(entry: ConfigEntry, selected: date) -> tuple[float, float]:
    # A day later the websocket login has expired, so read the way its handler does.
    rows = (await entry.runtime_data.days.read([selected]))[selected]["person.demo"]
    return rows[0]["start"], rows[0]["end"]


def stop(selected: date, hour: float) -> tuple[float, float]:
    start = dt_util.start_of_local_day(selected)
    return (start + timedelta(hours=hour)).timestamp(), (start + timedelta(hours=15.5)).timestamp()


async def test_manual_purge_keeps_partly_purged_day(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry
) -> None:
    # A manual purge reaches a day the retention still covers; its cutoff decides until a restart.
    selected = await partly_purged(hass, freezer, integration, 3)
    assert await first_stop(integration, selected) == stop(selected, 9)


async def test_older_settings_never_beat_recorder(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry
) -> None:
    selected = await partly_purged(hass, freezer, integration, 10)
    flow = await hass.config_entries.flow.async_init(
        "route_timeline", context={"source": "reconfigure", "entry_id": integration.entry_id}
    )
    settings = {"radius_m": 120, "minimum_minutes": 10, "accuracy_m": 100, "speed_kmh": 300}
    await hass.config_entries.flow.async_configure(flow["flow_id"], settings)
    await hass.async_block_till_done()
    assert await first_stop(integration, selected) == stop(selected, 15)


async def test_nightly_prune(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    # Options changed outside the form apply on the reload, and the next night prunes with them.
    hass.config_entries.async_update_entry(integration, options={"archive_years": 1, "archive_mb": 200})
    await hass.async_block_till_done()
    before = await earliest(client)
    await nightly(hass, dt_util.start_of_local_day(_TODAY + timedelta(days=1)))
    assert (before, await earliest(client)) == (_DAY.isoformat(), None)


async def test_purge_entities_forgets_tracker(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    before, after = _DAY - timedelta(days=1), _DAY + timedelta(days=2)
    for when in (_DAY, after):
        await import_file(hass, hass_client, integration, "person.demo", gpx(commute(when)))
    # The van's days include the month before, which holds nothing of the person's.
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(before) + commute(_DAY)))
    # Purging the tracker's history up to the day after _DAY also drops its archived days up to then.
    keep_days = (_TODAY - _DAY).days - 1
    await hass.services.async_call(
        "recorder", "purge_entities", {"entity_id": "person.demo", "keep_days": keep_days}, blocking=True
    )
    await hass.async_block_till_done()
    shown = {when: await day(client, when) for when in (before, _DAY, after)}
    assert {when: {entity: len(rows) for entity, rows in snapshot.items()} for when, snapshot in shown.items()} == {
        before: {"person.demo": 0, "device_tracker.demo_van": 3},
        _DAY: {"person.demo": 0, "device_tracker.demo_van": 3},
        after: {"person.demo": 3, "device_tracker.demo_van": 0},
    }


async def test_nightly_run_skips_a_purged_read(
    hass: HomeAssistant, disk: Path, freezer: FrozenDateTimeFactory, hass_ws_client: WebSocketGenerator
) -> None:
    now = dt_util.now()
    selected = now.date() - timedelta(days=3)
    record(hass, freezer, selected, [(11, 1.0), (11.5, 1.01)])
    await get_instance(hass).async_block_till_done()
    freezer.move_to(now)
    # The nightly read waits for the recorder; a purge in that moment must keep what it read out of the archive.
    async_fire_time_changed(
        hass, dt_util.start_of_local_day(now.date() + timedelta(days=1)) + timedelta(hours=3, minutes=17)
    )
    await hass.services.async_call(
        "recorder", "purge_entities", {"entity_id": "person.demo", "keep_days": 0}, blocking=True
    )
    await hass.async_block_till_done(wait_background_tasks=True)
    await async_wait_purge_done(hass)
    client = await hass_ws_client(hass)
    assert ((await day(client, selected))["person.demo"], archived(disk)) == ([], [])


async def test_removed_track_forgets_archive(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, disk: Path, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(_DAY)))
    track = next(track for track in integration.subentries.values() if track.unique_id == "device_tracker.demo_van")
    assert hass.config_entries.async_remove_subentry(integration, track.subentry_id)
    await hass.async_block_till_done()
    assert archived(disk) == []


async def test_archived_stops_match_current_zones(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, client: MockHAClientWebSocket, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    hass.states.async_set(
        "zone.work", "0", {"latitude": 1.01, "longitude": 2.0, "radius": 100, "friendly_name": "Work"}
    )
    await client.send_json_auto_id({"type": "route_timeline/day", "date": _DAY.isoformat()})
    rows = (await client.receive_json())["result"]["person.demo"]
    assert [row.get("zone") for row in rows] == [None, None, "Work"]


@pytest.mark.parametrize(
    ("back", "last_run"),
    [
        # A first start saves every finished day the recorder holds.
        pytest.param(2, [], id="first-start"),
        # Home Assistant was off for the nights after the last run, so the days that finished since are saved.
        pytest.param(2, [4], id="missed-nights"),
        # Those nights also missed the days their purges would have started on.
        pytest.param(10, [3], id="missed-purge-start"),
    ],
)
async def test_catch_up_at_start(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry, back: int, last_run: list[int]
) -> None:
    assert await restarted_and_purged(hass, freezer, integration, back, last_run) == 1


async def restarted_and_purged(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, entry: ConfigEntry, back: int, last_run: list[int]
) -> int:
    # Records a day `back` days ago, restarts with the given last archive runs, purges all but today, and counts the
    # day's stops and trips.
    now = dt_util.now()
    selected = now.date() - timedelta(days=back)
    record(hass, freezer, selected, [(11, 1.0), (11.5, 1.01)])
    await get_instance(hass).async_block_till_done()
    freezer.move_to(now)
    runs = Store[dict[str, str]](hass, 1, "route_timeline.archive_runs")
    await runs.async_remove()
    for days_ago in last_run:
        await runs.async_save({"last": (now.date() - timedelta(days=days_ago)).isoformat()})
    assert await hass.config_entries.async_reload(entry.entry_id)
    await hass.async_block_till_done(wait_background_tasks=True)
    await hass.services.async_call("recorder", "purge", {"keep_days": 1}, blocking=True)
    await async_wait_purge_done(hass)
    return len((await entry.runtime_data.days.read([selected]))[selected]["person.demo"])


async def test_no_catch_up_after_run_today(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry
) -> None:
    assert await restarted_and_purged(hass, freezer, integration, 2, [0]) == 0


async def test_manual_purge_cutoff_survives_restart(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, integration: ConfigEntry
) -> None:
    selected = await partly_purged(hass, freezer, integration, 3)
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert await first_stop(integration, selected) == stop(selected, 9)


async def test_purge_entities_by_read_only_user_keeps_archive(
    hass: HomeAssistant, import_track: Importer, client: MockHAClientWebSocket
) -> None:
    # The recorder refuses the call, so the archive keeps the tracker's days.
    await import_track("person.demo", gpx(commute(_DAY)))
    imported = await day(client, _DAY)
    with pytest.raises(Unauthorized):
        await purge_entities_as(hass, GROUP_ID_READ_ONLY)
    await hass.async_block_till_done()
    assert (await day(client, _DAY), imported["person.demo"] != []) == (imported, True)


async def purge_entities_as(hass: HomeAssistant, group: str) -> None:
    caller = Context(user_id=(await hass.auth.async_create_user("Caller", group_ids=[group])).id)
    await hass.services.async_call(
        "recorder", "purge_entities", {"entity_id": "person.demo", "keep_days": 0}, blocking=True, context=caller
    )


async def test_purge_entities_by_admin_forgets_tracker(
    hass: HomeAssistant, import_track: Importer, client: MockHAClientWebSocket
) -> None:
    await import_track("person.demo", gpx(commute(_DAY)))
    await purge_entities_as(hass, GROUP_ID_ADMIN)
    await hass.async_block_till_done()
    assert (await day(client, _DAY))["person.demo"] == []


@pytest.mark.parametrize(
    "damage",
    [
        pytest.param(lambda path: path.write_text("{", encoding="utf-8"), id="corrupt"),
        pytest.param(Path.mkdir, id="unreadable"),
    ],
)
async def test_damaged_month_is_skipped(
    hass: HomeAssistant, import_track: Importer, disk: Path, integration: ConfigEntry, damage: Callable[[Path], object]
) -> None:
    await import_track("person.demo", gpx(commute(_DAY)))
    damage(disk / f"route_timeline.archive.{_DAY.year - 1:04d}-01")
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert await integration.runtime_data.days.earliest() == _DAY


async def test_damaged_month_leaves_size_limit(
    hass: HomeAssistant, import_track: Importer, client: MockHAClientWebSocket, disk: Path, integration: ConfigEntry
) -> None:
    # Once read, a damaged month holds nothing, so it does not push older months over the size limit.
    await import_track("person.demo", gpx(commute(_DAY)))
    damaged = _DAY + timedelta(days=40)
    # Two megabytes of broken JSON, past the one megabyte limit set below.
    (disk / f"route_timeline.archive.{damaged:%Y-%m}").write_text("{".ljust(2_000_000), encoding="utf-8")
    assert await hass.config_entries.async_reload(integration.entry_id)
    assert await day(client, damaged) == {"person.demo": [], "device_tracker.demo_van": []}
    await options(hass, integration, "archive", {"archive_years": 5.0, "archive_mb": 1.0})
    assert await earliest(client) == _DAY.isoformat()


async def test_track_removed_while_unloaded_forgets_archive(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, disk: Path, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "device_tracker.demo_van", gpx(commute(_DAY)))
    assert await hass.config_entries.async_unload(integration.entry_id)
    track = next(track for track in integration.subentries.values() if track.unique_id == "device_tracker.demo_van")
    assert hass.config_entries.async_remove_subentry(integration, track.subentry_id)
    assert await hass.config_entries.async_setup(integration.entry_id)
    assert archived(disk) == []


async def test_nightly_run_reads_only_its_days(
    hass: HomeAssistant, integration: ConfigEntry, mocker: MockerFixture
) -> None:
    # Yesterday and the day the purge starts on are days apart, so each is read on its own.
    reads = mocker.spy(history, "get_significant_states")
    await nightly(hass, dt_util.start_of_local_day(dt_util.now().date() + timedelta(days=1)))
    assert integration.state is ConfigEntryState.LOADED
    # Each read spans its day and the padding on both sides.
    assert [(call.args[2] - call.args[1]) / timedelta(days=1) for call in reads.call_args_list] == pytest.approx([3, 3])


@pytest.mark.usefixtures("old_history")
@pytest.mark.parametrize(
    ("imported", "issues"),
    [
        # The archive shows the old day in full, so a longer retention would add nothing.
        pytest.param([_DAY], [], id="archived"),
        pytest.param([], ["short_retention"], id="not-archived"),
    ],
)
async def test_short_retention_skips_archived_days(
    hass: HomeAssistant, import_track: Importer, client: MockHAClientWebSocket, imported: list[date], issues: list[str]
) -> None:
    for when in imported:
        await import_track("person.demo", gpx(commute(when)))
    await day(client, _DAY)
    # The demo trackers have no states, so their missing-entity issues are left out.
    raised = [issue_id for key in ir.async_get(hass).issues if (issue_id := key[1]) == "short_retention"]
    assert raised == issues


@pytest.mark.parametrize("query", ["_history", "_whole"])
async def test_unload_waits_for_a_running_archive_query(
    hass: HomeAssistant, integration: ConfigEntry, mocker: MockerFixture, query: str
) -> None:
    # Unloading cancels the nightly run, and Home Assistant's shutdown or a test's teardown must not close the recorder
    # under its query.
    reading = threading.Event()
    finished: list[bool] = []
    mocker.patch.object(
        days_module, query, autospec=True, side_effect=slowed(getattr(days_module, query), reading, finished)
    )
    async_fire_time_changed(
        hass, dt_util.start_of_local_day(_TODAY + timedelta(days=1)) + timedelta(hours=3, minutes=17)
    )
    await hass.async_add_executor_job(reading.wait)
    assert await hass.config_entries.async_unload(integration.entry_id)
    # The query ran to its end, and the run stopped before the next one.
    assert finished == [True]


def slowed(query: Callable[_P, _T], reading: threading.Event, finished: list[bool]) -> Callable[_P, _T]:
    @wraps(query)
    def slow(*args: _P.args, **kwargs: _P.kwargs) -> _T:
        reading.set()
        time.sleep(0.2)
        result = query(*args, **kwargs)
        finished.append(True)
        return result

    return slow


_P = ParamSpec("_P")
_T = TypeVar("_T")


async def test_diagnostics_show_the_archive(
    hass: HomeAssistant, hass_client: ClientSessionGenerator, integration: ConfigEntry
) -> None:
    await import_file(hass, hass_client, integration, "person.demo", gpx(commute(_DAY)))
    await change_track(hass, integration, {"vehicle": {"odometer": "sensor.odometer"}})
    await hass.async_block_till_done()
    admin = Context(user_id=(await hass.auth.async_create_user("Admin", group_ids=[GROUP_ID_ADMIN])).id)
    await hass.services.async_call("recorder", "purge", {"keep_days": 3}, blocking=True, context=admin)
    await hass.async_block_till_done()
    diagnostics = await get_diagnostics_for_config_entry(hass, hass_client, integration)
    # A read once the purge is done no longer waits for it, while the archive keeps its cutoff.
    await async_wait_purge_done(hass)
    await integration.runtime_data.days.read([_DAY])
    after = (await get_diagnostics_for_config_entry(hass, hass_client, integration))["archive"]
    sizes = integration.runtime_data.days.archive.sizes
    # The purge cut three days back from 18:00 on 10 June in Los Angeles, which is 01:00 UTC on the 11th.
    cutoff = "2026-06-08T01:00:00+00:00"
    assert (diagnostics["archive"], after, list(sizes), diagnostics["vehicle_sensors"]) == (
        {"last_run": _TODAY.isoformat(), "purged": cutoff, "pending_purge": cutoff, "months": 1, "bytes": sizes},
        {"last_run": _TODAY.isoformat(), "purged": cutoff, "pending_purge": None, "months": 1, "bytes": sizes},
        [f"{_DAY:%Y-%m}"],
        {"person.demo": {"odometer": "sensor.odometer"}, "device_tracker.demo_van": {}},
    )
