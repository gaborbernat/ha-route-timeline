from __future__ import annotations

import pytest

from route_timeline.day import Samples, Zone, day, days
from route_timeline.timeline import Fix, Settings


def test_clip_trip_at_calendar_boundaries(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=1) for t in (0, 10, 20, 30, 40)]
    samples = Samples(fixes=fixes, activities=[], places=[])
    assert day(samples, settings, [], 15, 25) == [
        {
            "start": 15,
            "end": 25,
            "activity": None,
            "distance_m": pytest.approx(1111.95, abs=0.1),
            "path": [(5, 0.015), (5, 0.02), (5, 0.025)],
        }
    ]


def test_overlap(settings: Settings) -> None:
    samples = Samples(
        fixes=[Fix(time=t, position=(2, 1), accuracy=2) for t in (0, 600)],
        activities=[],
        places=[(-20, "Museum"), (420, "unknown"), (550, "Cafe"), (640, "Pier")],
    )
    zones = [Zone(name="District", center=(2, 1.001), radius=300), Zone(name="Gallery", center=(2, 1), radius=50)]
    assert day(samples, settings, zones, 60, 570) == [
        {"start": 60, "end": 570, "zone": "Gallery", "place": "Museum", "center": (2, 1)}
    ]


def test_exclude_next_day(settings: Settings) -> None:
    samples = Samples(fixes=[Fix(time=t, position=(2, 1), accuracy=2) for t in (600, 900)], activities=[], places=[])
    assert day(samples, settings, [], 0, 600) == []


def test_unlabelled_stop(settings: Settings) -> None:
    samples = Samples(fixes=[Fix(time=t, position=(1, 2), accuracy=1) for t in (0, 500)], activities=[], places=[])
    assert day(samples, settings, [], 0, 500) == [
        {"start": 0, "end": 500, "center": (1, 2), "zone": None, "place": None}
    ]


def test_no_fixes(settings: Settings) -> None:
    assert day(Samples(fixes=[], activities=[], places=[]), settings, [], 0, 3600) == []


def test_whole_trip(settings: Settings) -> None:
    samples = Samples(
        fixes=[Fix(time=t, position=(5, t / 1000), accuracy=1) for t in (0, 10)], activities=[], places=[]
    )
    assert day(samples, settings, [], 0, 60) == [
        {
            "start": 0,
            "end": 10,
            "activity": None,
            "distance_m": pytest.approx(1111.95, abs=0.1),
            "path": [(5, 0), (5, 0.01)],
        }
    ]


def test_sparse_trip_between_stays(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (600, 1), (2400, 1.01), (3000, 1.01)]
    ]
    before, trip, after = day(Samples(fixes=fixes, activities=[], places=[]), settings, [], 0, 3000)
    assert "distance_m" in trip
    assert trip["distance_m"] == pytest.approx(1111.95, abs=0.1)
    assert (before["end"], after["start"]) == (trip["start"], trip["end"])
    assert trip["end"] > trip["start"]


def test_days_clip_one_timeline(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=1) for t in (0, 10, 20, 30, 40)]
    samples = Samples(fixes=fixes, activities=[], places=[])
    windows = [(0, 20), (20, 40)]
    assert days(samples, settings, [], windows) == [day(samples, settings, [], *window) for window in windows]


def test_offline_activity_keeps_the_last_one(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=1) for t in (0, 10, 20, 30, 40)]
    samples = Samples(fixes=fixes, activities=[(0, "Automotive"), (15, "unavailable"), (25, "Automotive")], places=[])
    assert [row.get("activity") for row in day(samples, settings, [], 0, 40)] == ["Automotive"]
