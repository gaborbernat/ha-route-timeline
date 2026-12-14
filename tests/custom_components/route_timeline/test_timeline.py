from typing import TYPE_CHECKING

import pytest

from custom_components.route_timeline.timeline import Fix, Stay, Trip, timeline

if TYPE_CHECKING:
    from custom_components.route_timeline.timeline import Settings


def test_remove_only_isolated_jump_and_bad_fixes(settings: Settings) -> None:
    fixes = [
        Fix(time=0, position=(1, 1), accuracy=100),
        Fix(time=5, position=(0, 0), accuracy=1),
        Fix(time=10, position=(3, 2), accuracy=4),
        Fix(time=15, position=(1.002, 1), accuracy=101),
        Fix(time=30, position=(1.01, 1), accuracy=5),
        Fix(time=60, position=(1.02, 1), accuracy=6),
    ]
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert (trip.start, trip.end, trip.path, trip.distance_m, trip.activity) == (
        0,
        60,
        (fixes[0], fixes[4], fixes[5]),
        pytest.approx(2223.56, abs=0.1),
        None,
    )


def test_merge_adjacent_stays(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (300, 1), (310, 1.002), (610, 1.002)]
    ]
    assert list(timeline(fixes, [], settings)) == [Stay(start=0, end=610, center=(1, 1.001))]


def test_wrap_longitude(settings: Settings) -> None:
    fixes = [Fix(time=0, position=(179.9999, 1), accuracy=1), Fix(time=600, position=(-179.9999, 1), accuracy=1)]
    assert list(timeline(fixes, [], settings)) == [Stay(start=0, end=600, center=(-180, 1))]


@pytest.mark.parametrize(
    ("resumed", "expected"), [pytest.param(741, 0, id="within-lag"), pytest.param(742, 1, id="after-lag")]
)
def test_activity_minimum(settings: Settings, resumed: int, expected: int) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (60, 1.004), (380, 1.004), (441, 1.009)]
    ]
    segments = timeline(fixes, [(0, "Walking"), (60, "Still"), (resumed, "Walking")], settings)
    assert sum(isinstance(segment, Stay) for segment in segments) == expected


def test_sparse_drive(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (500, 1.01), (510, 1.01), (900, 1.02)]
    ]
    before, stop, after = timeline(fixes, [(0, "Driving")], settings)
    assert isinstance(stop, Stay)
    assert (before.end, (stop.start, stop.end, stop.center), after.start) == (
        pytest.approx(80, abs=1),
        (pytest.approx(80, abs=1), pytest.approx(820, abs=1), (1, 1.01)),
        pytest.approx(820, abs=1),
    )


def test_check_trip_speed(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (30, 1.01), (330, 1.012), (390, 1.02)]
    ]
    trips = timeline(fixes, [(0, "Walking"), (30, "Driving"), (330, "Bike")], settings)
    assert [(trip.activity, trip.start, trip.end) for trip in trips if isinstance(trip, Trip)] == [
        ("Driving", 0, 30),
        (None, 30, 330),
        ("Bike", 330, 390),
    ]


def test_distant_stays_keep_connecting_trip(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (300, 1), (360, 1.01), (710, 1.01)]
    ]
    before, trip, after = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert (before, trip.path, after) == (
        Stay(start=0, end=300, center=(1, 1)),
        tuple(fixes[1:3]),
        Stay(start=360, end=710, center=(1, 1.01)),
    )


def test_walk_with_drift(settings: Settings) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1)
        for time, lat in [(0, 1), (20, 1.003), (40, 1.0042), (60, 1.0033), (360, 1.0036), (380, 1.009)]
    ]
    result = list(timeline(fixes, [(0, "Walking")], settings))
    assert [type(item) for item in result] == [Trip]


def test_short_recording_preserves_every_fix(settings: Settings) -> None:
    fixes = [Fix(time=index / 10, position=(1, 1 + index / 10000000), accuracy=5) for index in range(1200)]
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert trip.path == tuple(fixes)
