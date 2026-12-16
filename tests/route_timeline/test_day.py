from __future__ import annotations

import pytest

from route_timeline.day import Samples, Zone, day
from route_timeline.timeline import Fix, Settings


def test_clip_trip_at_calendar_boundaries(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=t / 10) for t in (0, 10, 20, 30, 40)]
    samples = Samples(fixes=fixes, activities=[], places=[])
    assert day(samples, settings, [], 15, 25) == [
        {
            "start": 15,
            "end": 25,
            "activity": "Driving",
            "distance_m": pytest.approx(1111.95, abs=0.1),
            "path": [(5, 0.015), (5, 0.02), (5, 0.025)],
            "times": [0, 5, 5],
            "accuracy": [2, 2, 3],
        }
    ]


@pytest.mark.parametrize(
    ("end", "path", "times", "accuracy"),
    [
        pytest.param(10, [(5, 0), (5, 0.01)], [0, 10], [8, 2], id="at-a-fix"),
        pytest.param(15, [(5, 0), (5, 0.01), (5, 0.015)], [0, 10, 5], [8, 2, 6], id="between-fixes"),
    ],
)
def test_clip_takes_accuracy_from_the_fixes_around_it(
    settings: Settings, end: float, path: list[tuple[float, float]], times: list[int], accuracy: list[int]
) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=a) for t, a in [(0, 8), (10, 2), (20, 6)]]
    assert day(Samples(fixes=fixes, activities=[], places=[]), settings, [], 0, end) == [
        {
            "start": 0,
            "end": end,
            "activity": "Driving",
            "distance_m": pytest.approx(end * 111.195, abs=0.1),
            "path": path,
            "times": times,
            "accuracy": accuracy,
        }
    ]


def test_clip_at_a_fix_keeps_its_accuracy(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=t / 10) for t in (0, 10, 20, 30, 40)]
    route = day(Samples(fixes=fixes, activities=[], places=[]), settings, [], 10, 30)[0]
    assert route == {
        "start": 10,
        "end": 30,
        "activity": "Driving",
        "distance_m": pytest.approx(2223.9, abs=0.1),
        "path": [(5, 0.01), (5, 0.02), (5, 0.03)],
        "times": [0, 10, 10],
        "accuracy": [1, 2, 3],
    }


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
            "activity": "Driving",
            "distance_m": pytest.approx(1111.95, abs=0.1),
            "path": [(5, 0), (5, 0.01)],
            "times": [0, 10],
            "accuracy": [1, 1],
        }
    ]


def test_route_rounds_points_to_about_a_meter(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5.123456789, t / 1000 + 0.000004), accuracy=7.6) for t in (0, 10.6)]
    assert day(Samples(fixes=fixes, activities=[], places=[]), settings, [], 0, 60) == [
        {
            "start": 0,
            "end": 10.6,
            "activity": "Driving",
            "distance_m": pytest.approx(1178.7, abs=0.1),
            "path": [(5.12346, 0), (5.12346, 0.0106)],
            "times": [0, 11],
            "accuracy": [8, 8],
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
    times = trip.get("times", [])
    assert (times[0], sum(times)) == (0, round(trip["end"] - trip["start"]))


def test_offline_activity_keeps_the_last_one(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, t / 1000), accuracy=1) for t in (0, 10, 20, 30, 40)]
    samples = Samples(fixes=fixes, activities=[(0, "Automotive"), (15, "unavailable"), (25, "Automotive")], places=[])
    assert [row.get("activity") for row in day(samples, settings, [], 0, 40)] == ["Driving"]


@pytest.mark.parametrize(
    ("state", "name"),
    [
        pytest.param("not_home, Ralphs, supermarket, 20060, Ventura Boulevard", "Ralphs", id="named"),
        pytest.param("house, 6564 Platt Avenue", "6564 Platt Avenue", id="address"),
        pytest.param("path, Pressman Trail", "Pressman Trail", id="category-first"),
        pytest.param("not_home, 20060, Ventura Boulevard", "20060 Ventura Boulevard", id="house-number"),
        pytest.param("not_home, house, 12B, Oak Street", "12B Oak Street", id="house-letter"),
        pytest.param("not_home, 7-Eleven, convenience, 5135, Topanga", "7-Eleven", id="digit-brand"),
        pytest.param("not_home, 76, fuel, 20001, Ventura Boulevard", "76", id="number-brand"),
        pytest.param("not_home, 24 Hour Fitness, fitness_centre, 21841, Ventura", "24 Hour Fitness", id="number-word"),
        pytest.param("work", "work", id="lowercase"),
        pytest.param("not_home, secondary, Oxnard Street, Los Angeles, California", "Oxnard Street", id="city-after"),
        pytest.param("not_home, path, Pressman Trail, Woodland Hills", "Pressman Trail", id="suburb-after"),
        pytest.param("not_home, parking, Variel Avenue, 91367", "Variel Avenue", id="postcode-after"),
        pytest.param("not_home, path", "path", id="lone-category"),
        pytest.param("7-Eleven, Topanga Canyon Boulevard", "7-Eleven", id="brand-before-street"),
        pytest.param("dm-drogerie markt, chemist, 3, Hauptstraße", "dm-drogerie markt", id="lowercase-brand"),
        pytest.param("Ralphs, supermarket", "Ralphs", id="trailing-category"),
        pytest.param(
            "not_home, house, 21943-21947, Ventura Boulevard", "21943-21947 Ventura Boulevard", id="number-range"
        ),
        pytest.param("Museum", "Museum", id="plain"),
        pytest.param("not_home", None, id="tracker-only"),
    ],
)
def test_readable_place_name(settings: Settings, state: str, name: str | None) -> None:
    samples = Samples(
        fixes=[Fix(time=t, position=(1, 2), accuracy=1) for t in (0, 500)], activities=[], places=[(0, state)]
    )
    (stop,) = day(samples, settings, [], 0, 500)
    assert stop.get("place") == name


@pytest.mark.parametrize(
    ("window", "sparse"),
    [
        pytest.param((0, 2000), [True], id="whole"),
        pytest.param((0, 899), [False], id="before-gap-ends"),
        pytest.param((0, 900), [True], id="gap-inside"),
        pytest.param((1000, 2000), [False], id="after-gap"),
        pytest.param((100, 1000), [True], id="clipped-gap"),
        pytest.param((101, 1000), [False], id="clipped-short"),
        pytest.param((0, 500), [False], id="gap-split-before-midnight"),
        pytest.param((500, 2000), [False], id="gap-split-after-midnight"),
    ],
)
def test_flag_sparse_route(settings: Settings, window: tuple[float, float], sparse: list[bool]) -> None:
    fixes = [Fix(time=t, position=(5, t / 100000), accuracy=1) for t in (0, 1000, 1010)]
    rows = day(Samples(fixes=fixes, activities=[], places=[]), settings, [], *window)
    assert [row.get("sparse", False) for row in rows] == sparse
