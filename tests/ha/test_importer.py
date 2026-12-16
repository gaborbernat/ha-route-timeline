from __future__ import annotations

import codecs
import json
from dataclasses import astuple
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Final, NamedTuple

import pytest

from custom_components.route_timeline.importer import GPX_LIMIT_MB, TooLargeError, read

if TYPE_CHECKING:
    from pathlib import Path

    from custom_components.route_timeline.importer import JSON


def at(clock: str) -> float:
    return datetime.fromisoformat(f"2024-06-01T{clock}-07:00").timestamp()


def iso(clock: str) -> str:
    return f"2024-06-01T{clock}.000-07:00"


Change = tuple[float, str]


class Fix(NamedTuple):
    time: float
    position: tuple[float, float]
    accuracy: float


class Samples(NamedTuple):
    fixes: list[Fix]
    activities: list[Change]
    places: list[Change]


def fix(clock: str, lat: float, lon: float = 2, accuracy: float = 0) -> Fix:
    return Fix(time=at(clock), position=(lon, lat), accuracy=accuracy)


_ANDROID: Final[JSON] = {
    "semanticSegments": [
        {
            "startTime": iso("08:00:00"),
            "endTime": iso("08:10:00"),
            "visit": {"topCandidate": {"semanticType": "INFERRED_HOME", "placeLocation": {"latLng": "1.0°, 2.0°"}}},
        },
        {
            "startTime": iso("08:10:00"),
            "endTime": iso("08:30:00"),
            "activity": {
                "start": {"latLng": "1.0°, 2.0°"},
                "end": {"latLng": "1.01°, 2.0°"},
                "topCandidate": {"type": "IN_PASSENGER_VEHICLE"},
            },
        },
        {
            "startTime": iso("08:00:00"),
            "endTime": iso("10:00:00"),
            "timelinePath": [
                {"point": "1.005°, 2.0°", "time": iso("08:20:00")},
                {"point": "not a position", "time": iso("08:21:00")},
                {"point": "1.006°, 2.0°"},
                "garbage",
            ],
        },
        {"startTime": iso("09:00:00"), "endTime": iso("09:05:00"), "visit": {"topCandidate": {"placeLocation": {}}}},
        {"startTime": iso("09:00:00"), "endTime": iso("09:05:00"), "activity": {"start": {"latLng": "1°, 2°"}}},
        {"startTime": iso("09:00:00"), "endTime": iso("09:05:00"), "other": {}},
        {"startTime": "yesterday", "endTime": iso("09:05:00"), "visit": {}},
        {"startTime": "2024-06-01T09:00:00", "endTime": iso("09:05:00"), "visit": {}},
    ],
    "rawSignals": [
        {"position": {"LatLng": "1.01°, 2.0°", "accuracyMeters": 12, "timestamp": iso("08:40:00")}},
        {"position": {"LatLng": "91°, 2°", "timestamp": iso("08:41:00")}},
        {"wifiScan": {}},
    ],
}
_IOS: Final[JSON] = [
    {
        "startTime": iso("08:00:00"),
        "endTime": iso("08:10:00"),
        "visit": {"topCandidate": {"semanticType": "Inferred Work", "placeLocation": "geo:1.000000,2.000000"}},
    },
    {
        "startTime": iso("08:10:00"),
        "endTime": iso("08:30:00"),
        "activity": {"start": "geo:1.0,2.0", "end": "geo:1.01,2.0", "topCandidate": {"type": "cycling"}},
    },
    {
        "startTime": iso("08:00:00"),
        "endTime": iso("10:00:00"),
        "timelinePath": [{"point": "geo:1.005,2.0", "durationMinutesOffsetFromStartTime": "20"}],
    },
    {
        "startTime": iso("09:00:00"),
        "endTime": iso("09:05:00"),
        "visit": {"topCandidate": {"semanticType": "Unknown", "placeLocation": "geo:1.02,2.0"}},
    },
]
_TAKEOUT: Final[JSON] = {
    "timelineObjects": [
        {
            "placeVisit": {
                "location": {"latitudeE7": 10000000, "longitudeE7": 20000000, "name": "Cafe"},
                "duration": {"startTimestamp": "2024-06-01T15:00:00Z", "endTimestamp": "2024-06-01T15:10:00Z"},
            }
        },
        {
            "activitySegment": {
                "startLocation": {"latitudeE7": 10000000, "longitudeE7": 20000000},
                "endLocation": {"latitudeE7": 10100000, "longitudeE7": 20000000},
                "duration": {"startTimestampMs": "1717254600000", "endTimestampMs": "1717255800000"},
                "activityType": "WALKING",
                "waypointPath": {"waypoints": [{"latE7": 10050000, "lngE7": 20000000}]},
            }
        },
        {
            "activitySegment": {
                "duration": {"startTimestamp": "2024-06-01T15:30:00Z", "endTimestamp": "2024-06-01T15:40:00Z"},
                "activityType": "PARAGLIDING",
                "simplifiedRawPath": {"points": [{"latE7": 10100000, "lngE7": 20000000, "timestamp": iso("08:35:00")}]},
            }
        },
        {
            "activitySegment": {
                "duration": {"startTimestamp": "2024-06-01T15:40:00Z", "endTimestamp": "2024-06-01T15:50:00Z"},
                "startLocation": {"latitudeE7": 10100000, "longitudeE7": 20000000},
                "activityType": "",
            }
        },
        {"activitySegment": {"duration": {}}},
        {"transitPath": {}},
        {
            "placeVisit": {
                "location": {"latitudeE7": "1", "longitudeE7": 20000000, "semanticType": "TYPE_HOME"},
                "duration": {"startTimestamp": "2024-06-01T16:00:00Z", "endTimestamp": "2024-06-01T16:10:00Z"},
            }
        },
        {
            "placeVisit": {
                "location": {"latitudeE7": 10200000, "longitudeE7": 20000000, "semanticType": "HOME"},
                "duration": {"startTimestamp": "2024-06-01T16:00:00Z", "endTimestamp": "2024-06-01T16:10:00Z"},
            }
        },
        {
            "placeVisit": {
                "location": {"latitudeE7": 10300000, "longitudeE7": 20000000},
                "duration": {"startTimestamp": "2024-06-01T16:20:00Z", "endTimestamp": "2024-06-01T16:21:00Z"},
            }
        },
    ]
}
_RECORDS: Final[JSON] = {
    "locations": [
        {"latitudeE7": 10000000, "longitudeE7": 20000000, "accuracy": 20, "timestamp": "2024-06-01T15:00:00Z"},
        {"latitudeE7": 10100000, "longitudeE7": 20000000, "timestampMs": "1717254600000"},
        {"latitudeE7": 10100000, "longitudeE7": 2000000000, "timestampMs": "1717254600000"},
        {"latitudeE7": 10100000, "longitudeE7": 20000000, "timestamp": 1.5},
        "garbage",
    ]
}


@pytest.mark.parametrize(
    ("document", "expected", "skipped"),
    [
        pytest.param(
            _ANDROID,
            Samples(
                fixes=[
                    fix("08:00:00", 1),
                    fix("08:05:00", 1),
                    fix("08:10:00", 1),
                    fix("08:10:00", 1),
                    fix("08:20:00", 1.005),
                    fix("08:30:00", 1.01),
                    fix("08:40:00", 1.01, accuracy=12),
                ],
                activities=[(at("08:10:00"), "Driving"), (at("08:30:00"), "Still")],
                places=[(at("08:00:00"), "Home"), (at("08:10:00"), "")],
            ),
            7,
            id="android",
        ),
        pytest.param(
            _IOS,
            Samples(
                fixes=[
                    fix("08:00:00", 1),
                    fix("08:05:00", 1),
                    fix("08:10:00", 1),
                    fix("08:10:00", 1),
                    fix("08:20:00", 1.005),
                    fix("08:30:00", 1.01),
                    fix("09:00:00", 1.02),
                    fix("09:05:00", 1.02),
                ],
                activities=[(at("08:10:00"), "Cycling"), (at("08:30:00"), "Still")],
                places=[(at("08:00:00"), "Work"), (at("08:10:00"), "")],
            ),
            0,
            id="ios",
        ),
        pytest.param(
            _TAKEOUT,
            Samples(
                fixes=[
                    fix("08:00:00", 1),
                    fix("08:05:00", 1),
                    fix("08:10:00", 1),
                    fix("08:10:00", 1),
                    fix("08:20:00", 1.005),
                    fix("08:30:00", 1.01),
                    fix("08:35:00", 1.01),
                    fix("09:00:00", 1.02),
                    fix("09:05:00", 1.02),
                    fix("09:10:00", 1.02),
                    fix("09:20:00", 1.03),
                    fix("09:21:00", 1.03),
                ],
                activities=[
                    (at("08:10:00"), "Walking"),
                    (at("08:30:00"), "Paragliding"),
                    (at("08:30:00"), "Still"),
                    (at("08:40:00"), "Still"),
                ],
                places=[(at("08:00:00"), "Cafe"), (at("08:10:00"), ""), (at("09:00:00"), "Home"), (at("09:10:00"), "")],
            ),
            3,
            id="takeout",
        ),
        pytest.param(
            _RECORDS,
            Samples(fixes=[fix("08:00:00", 1, accuracy=20), fix("08:10:00", 1.01)], activities=[], places=[]),
            3,
            id="records",
        ),
    ],
)
def test_google_formats(tmp_path: Path, document: JSON, expected: Samples, skipped: int) -> None:
    assert imported(write(tmp_path, document)) == Result(expected, skipped, 0)


def imported(path: Path, oldest: float = float("-inf")) -> Result:
    result = read(path, oldest)
    return Result(Samples(*astuple(result.samples)), result.skipped, result.others)


def write(tmp_path: Path, document: JSON, name: str = "Timeline.json") -> Path:
    path = tmp_path / name
    path.write_text(json.dumps(document), encoding="utf-8")
    return path


class Result(NamedTuple):
    samples: Samples
    skipped: int
    others: int


def test_gpx(tmp_path: Path) -> None:
    path = tmp_path / "ride.GPX"
    # A time without an offset, which GPX defines as UTC, and a point older than the archive keeps.
    track = """<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk><trkseg>
    <trkpt lat="1.01" lon="2"><time>2024-06-01T15:10:00</time></trkpt>
    <trkpt lat="1" lon="2"><time>2024-06-01T15:00:00Z</time></trkpt>
    <trkpt lat="1.02" lon="2"></trkpt>
    <trkpt lat="1.03" lon="2"><time>2024-05-31T15:00:00Z</time></trkpt>
  </trkseg></trk>
</gpx>"""
    path.write_text(track, encoding="utf-8")
    assert imported(path, at("00:00:00")) == Result(
        Samples(fixes=[fix("08:00:00", 1), fix("08:10:00", 1.01)], activities=[], places=[]), 1, 0
    )


@pytest.mark.parametrize(
    ("size", "error"),
    [
        # A file at the limit is read, and these zero bytes are no GPX.
        pytest.param(GPX_LIMIT_MB * 1_000_000, ValueError, id="at-limit"),
        pytest.param(GPX_LIMIT_MB * 1_000_000 + 1, TooLargeError, id="over-limit"),
    ],
)
def test_gpx_size_limit(tmp_path: Path, size: int, error: type[Exception]) -> None:
    path = tmp_path / "ride.gpx"
    with path.open("wb") as file:
        file.truncate(size)
    with pytest.raises(error):
        read(path, float("-inf"))


def test_json_with_byte_order_mark(tmp_path: Path) -> None:
    # Windows editors save JSON with a byte order mark, which the JSON parser rejects.
    path = write(tmp_path, _RECORDS)
    expected = imported(path)
    path.write_bytes(codecs.BOM_UTF8 + path.read_bytes())
    assert imported(path) == expected


def test_skips_broken_entries(tmp_path: Path) -> None:
    document: list[JSON] = [
        timed(visit={"topCandidate": {"placeLocation": "geo:1,2"}}),
        {"startTime": "9" * 25, "endTime": iso("09:00:00"), "visit": {}},
        *(
            timed(timelinePath=[{"point": "geo:1,2", "durationMinutesOffsetFromStartTime": offset}])
            for offset in ("abc", "1e300", "nan")
        ),
        timed(activity={"topCandidate": {"type": "UNKNOWN_ACTIVITY_TYPE"}}),
    ]
    result = imported(write(tmp_path, document))
    assert (len(result.samples.fixes), result.samples.activities, result.skipped) == (13, [], 4)


def timed(**fields: JSON) -> JSON:
    return {"startTime": iso("08:00:00"), "endTime": iso("09:00:00"), **fields}


@pytest.mark.parametrize(
    ("oldest", "kept", "skipped"),
    [
        # 111 visits and a shorter one fill the limit, so the next visit and trip are skipped.
        pytest.param(float("-inf"), 1_000_000, 2, id="full"),
        # Visits older than the archive keeps do not count, so the newest ones and the trip fit.
        pytest.param(datetime(2011, 1, 1, tzinfo=UTC).timestamp(), 8881 + 8929 + 2, 0, id="older-left-out"),
    ],
)
def test_caps_positions(tmp_path: Path, oldest: float, kept: int, skipped: int) -> None:
    # A visit is cut to a month of five minute steps, 8929 positions.
    document: list[JSON] = [
        *(visit(datetime(year, 1, 1, tzinfo=UTC), timedelta(days=365)) for year in range(1900, 2011)),
        visit(datetime(2011, 1, 1, tzinfo=UTC), timedelta(minutes=5 * 8880)),
        visit(datetime(2012, 1, 1, tzinfo=UTC), timedelta(days=31)),
        timed(activity={"start": "geo:1,2", "end": "geo:1.01,2"}),
    ]
    result = imported(write(tmp_path, document), oldest)
    assert (len(result.samples.fixes), result.skipped) == (kept, skipped)


def visit(start: datetime, length: timedelta) -> JSON:
    return {
        "startTime": start.isoformat(),
        "endTime": (start + length).isoformat(),
        "visit": {"topCandidate": {"placeLocation": "geo:1,2"}},
    }


def test_all_older_than_kept(tmp_path: Path) -> None:
    # A file read whole but older than the archive keeps imports nothing; it is not unreadable.
    result = imported(write(tmp_path, _RECORDS), at("23:00:00"))
    assert (result.samples.fixes, result.skipped) == ([], 3)


def test_records_keep_busiest_device(tmp_path: Path) -> None:
    locations: list[JSON] = [
        {"latitudeE7": 10000000, "longitudeE7": 20000000, "timestamp": "2024-06-01T15:00:00Z", "deviceTag": 1},
        {"latitudeE7": 10100000, "longitudeE7": 20000000, "timestamp": "2024-06-01T15:10:00Z", "deviceTag": 1},
        {"latitudeE7": 50000000, "longitudeE7": 20000000, "timestamp": "2024-06-01T15:05:00Z", "deviceTag": 2},
    ]
    assert imported(write(tmp_path, {"locations": locations})) == Result(
        Samples(fixes=[fix("08:00:00", 1), fix("08:10:00", 1.01)], activities=[], places=[]), 0, 1
    )


@pytest.mark.parametrize(
    ("name", "content"),
    [
        pytest.param("Timeline.json", "{", id="broken-json"),
        pytest.param("Timeline.json", '{"other": []}', id="unknown-json"),
        pytest.param("Timeline.json", '{"locations": []}', id="no-positions"),
        pytest.param("Timeline.json", "[1, 2]", id="no-segments"),
        pytest.param("Timeline.json", "5", id="scalar"),
        pytest.param("Timeline.json", '{"locations": [{"accuracy": NaN}]}', id="not-json"),
        pytest.param("ride.gpx", "<gpx", id="broken-gpx"),
        pytest.param("ride.gpx", '<gpx version="1.1"><trk><trkseg></trkseg></trk></gpx>', id="empty-gpx"),
    ],
)
def test_unreadable(tmp_path: Path, name: str, content: str) -> None:
    path = tmp_path / name
    path.write_text(content, encoding="utf-8")
    with pytest.raises(ValueError, match=r"."):
        read(path, float("-inf"))
