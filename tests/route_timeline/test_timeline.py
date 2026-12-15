from __future__ import annotations

from math import cos, sin

import pytest

from route_timeline.timeline import MAX_GAP_S, Fix, Settings, Stay, Trip, timeline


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


@pytest.mark.parametrize(
    "driving",
    [
        pytest.param("Driving", id="template"),
        pytest.param("Automotive", id="ios"),
        pytest.param("in_vehicle", id="android"),
    ],
)
def test_sparse_drive(settings: Settings, driving: str) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (500, 1.01), (510, 1.01), (900, 1.02)]
    ]
    before, stop, after = timeline(fixes, [(0, driving)], settings)
    assert isinstance(stop, Stay)
    assert (before.end, (stop.start, stop.end, stop.center), after.start) == (
        pytest.approx(80, abs=1),
        (pytest.approx(80, abs=1), pytest.approx(820, abs=1), (1, 1.01)),
        pytest.approx(820, abs=1),
    )


@pytest.mark.parametrize(
    ("walking", "driving"),
    [
        pytest.param("Walking", "Driving", id="template"),
        pytest.param("Stationary", "Automotive", id="ios"),
        pytest.param("on_foot", "in_vehicle", id="android"),
    ],
)
def test_check_trip_speed_by_vocabulary(settings: Settings, walking: str, driving: str) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (30, 1.01), (330, 1.012), (390, 1.02)]
    ]
    trips = timeline(fixes, [(0, walking), (30, driving), (330, "Train")], settings)
    assert [(trip.activity, trip.start, trip.end) for trip in trips if isinstance(trip, Trip)] == [
        ("Driving", 0, 30),
        (None, 30, 330),
        ("Train", 330, 390),
    ]


@pytest.mark.parametrize(
    "activity",
    [pytest.param("Bike", id="bike"), pytest.param("Sailing", id="sailing"), pytest.param("Train", id="train")],
)
def test_check_trip_speed(settings: Settings, activity: str) -> None:
    fixes = [
        Fix(time=time, position=(1, lat), accuracy=1) for time, lat in [(0, 1), (30, 1.01), (330, 1.012), (390, 1.02)]
    ]
    trips = timeline(fixes, [(0, "Walking"), (30, "Driving"), (330, activity)], settings)
    assert [(trip.activity, trip.start, trip.end) for trip in trips if isinstance(trip, Trip)] == [
        ("Driving", 0, 30),
        (None, 30, 330),
        (activity, 330, 390),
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
    fixes = [Fix(time=index / 10, position=(1, 1 + index / 100000), accuracy=5) for index in range(1200)]
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert trip.path == tuple(fixes)


def test_activity_between_fixes(settings: Settings) -> None:
    fixes = [Fix(time=time, position=(2, 1 + time / 60000), accuracy=2) for time in (0, 120, 240)]
    trips = list(timeline(fixes, [(0, "Walking"), (60, "Bike"), (90, "Walking")], settings))
    assert [(item.activity, item.start, item.end) for item in trips if isinstance(item, Trip)] == [
        ("Walking", 0, 60),
        ("Bike", 60, 90),
        ("Walking", 90, 240),
    ]
    assert sum(item.distance_m for item in trips if isinstance(item, Trip)) == pytest.approx(444.78, abs=0.1)


def test_short_pause_without_movement(settings: Settings) -> None:
    fixes = [Fix(time=time, position=(1, 1), accuracy=5) for time in (0, 0.003, 60, 120)]
    assert list(timeline(fixes, [], settings)) == []


def test_offline_gap(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(1, 1), accuracy=1) for t in (0, MAX_GAP_S)]
    assert list(timeline(fixes, [], settings)) == []


def test_dense_pause_before_departure(settings: Settings) -> None:
    fixes = [Fix(time=t / 10, position=(1, 1), accuracy=1) for t in range(2000)]
    fixes.append(Fix(time=900, position=(1, 1.01), accuracy=1))
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert trip.path == tuple(fixes)


def test_activity_before_drifting_cluster(settings: Settings) -> None:
    fixes = [
        Fix(time=t, position=(1, lat), accuracy=1)
        for t, lat in [(0, 1), (10, 1.001), (15, 1.001), (20, 1.0019), (300, 1.0019), (320, 1.005)]
    ]
    segments = timeline(fixes, [(0, "Walking"), (10, "Still"), (320, "Walking")], settings)
    assert not any(isinstance(segment, Stay) for segment in segments)


@pytest.mark.parametrize(
    ("offsets", "arrival"),
    [pytest.param([0, 70, 71, 130, 130], 60, id="wide"), pytest.param([0, 30, 112, 95, 95], 52.38, id="drift")],
)
def test_later_start_extends_short_cluster(offsets: list[int], arrival: float) -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={}, accuracy_m=100, speed_kmh=300)
    fixes = [
        Fix(time=t, position=(1, 1 + north / 111195), accuracy=1)
        for t, north in zip([0, 60, 120, 180, 680], offsets, strict=True)
    ]
    _, stay = timeline(fixes, [], settings)
    assert isinstance(stay, Stay)
    assert (stay.start, stay.end) == (pytest.approx(arrival, abs=0.01), 680)


def test_brief_pause_at_end_of_long_trip(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(2, lat), accuracy=1) for t, lat in [(0, 1), (300, 1.01), (320, 1.01)]]
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert trip.path == tuple(fixes)


def test_speed_check_stops_at_offline_gap(settings: Settings) -> None:
    fixes = [
        Fix(time=0, position=(1, 1), accuracy=1),
        Fix(time=18000, position=(30, 1), accuracy=1),
        Fix(time=18000 + MAX_GAP_S, position=(30, 1), accuracy=1),
    ]
    (flight,) = timeline(fixes, [], settings)
    assert isinstance(flight, Trip)
    assert flight.path == tuple(fixes[:2])


@pytest.mark.parametrize(
    ("radius", "latitude", "arrival"),
    [
        pytest.param(0, 1.001, 525, id="stationary"),
        pytest.param(20, 1.001, 525, id="circling"),
        pytest.param(40, 1.001, 495.4, id="wide-circle"),
        pytest.param(20, 1.0008, 491.5, id="late-arrival"),
    ],
)
def test_dense_pause_before_nearby_stop(radius: int, latitude: float, arrival: float) -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={"Bike": 120}, accuracy_m=100, speed_kmh=300)
    fixes = [
        Fix(time=t / 10, position=(1 + radius * cos(t / 60) / 111195, 1 + radius * sin(t / 60) / 111195), accuracy=1)
        for t in range(5001)
    ]
    fixes.extend(Fix(time=t, position=(1, latitude), accuracy=1) for t in (525, 1200))
    trip, stop = timeline(fixes, [(-600, "Bike"), (-120, "Still")], settings)
    assert isinstance(trip, Trip)
    assert isinstance(stop, Stay)
    assert (trip.end, stop.start, stop.end) == (arrival, arrival, 1200)


def test_unused_activity_override_on_dense_track() -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={"Bike": 120}, accuracy_m=100, speed_kmh=300)
    fixes = [Fix(time=0, position=(1, 1), accuracy=1)]
    fixes.extend(
        Fix(time=100 + step / 10, position=(1 + 0.000001 * (step % 5), 1.001), accuracy=1) for step in range(4801)
    )
    fixes.append(Fix(time=680, position=(1, 1.002), accuracy=1))
    (trip,) = timeline(fixes, [], settings)
    assert isinstance(trip, Trip)
    assert trip.path == tuple(fixes)


def test_final_cluster_contains_activity_stop() -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={"Bike": 120}, accuracy_m=100, speed_kmh=300)
    fixes = [
        Fix(time=time, position=(1, 1 + north / 111195), accuracy=5)
        for time, north in [(504, 83), (624, 59), (629, -23), (749, 17), (750, -5), (870, -102), (875, 98), (880, 36)]
    ]
    _, stop, _ = timeline(fixes, [(0, "Bike")], settings)
    assert isinstance(stop, Stay)
    assert (stop.start, stop.end) == (629, pytest.approx(799.73, abs=0.15))


def test_dense_pause_during_walk() -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={"Walking": 900}, accuracy_m=100, speed_kmh=300)
    fixes = [Fix(time=0, position=(1, 1), accuracy=1)]
    fixes.extend(Fix(time=100 + step / 8, position=(1, 1.001 + step % 5 / 1e6), accuracy=1) for step in range(5761))
    fixes.append(Fix(time=900, position=(1, 1.002), accuracy=1))
    segments = timeline(fixes, [(0, "Walking"), (100, "Still"), (900, "Walking")], settings)
    assert [type(segment) for segment in segments] == [Trip, Trip]


def test_shorter_approach_extends_departure_estimate() -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={}, accuracy_m=100, speed_kmh=300)
    fixes = [
        Fix(time=time, position=(1, 1 + north / 111195), accuracy=1)
        for time, north in [(0, 0), (10, 60), (30, 60), (670, 140)]
    ]
    _, stop, _ = timeline(fixes, [], settings)
    assert isinstance(stop, Stay)
    assert (stop.start, stop.end) == (10, pytest.approx(612.86, abs=0.01))


def test_dense_drift_after_bike_ride() -> None:
    settings = Settings(radius_m=75, minimum_s=600, activity_minimum_s={"Bike": 120}, accuracy_m=100, speed_kmh=300)
    fixes = [Fix(time=t / 10, position=(1, 1 + 120 * t / 5000 / 111195), accuracy=1) for t in range(5001)]
    fixes.extend(Fix(time=t, position=(1, 1 + 200 / 111195), accuracy=1) for t in (525, 1200))
    trip, stop = timeline(fixes, [(-600, "Bike"), (-120, "Still")], settings)
    assert isinstance(trip, Trip)
    assert isinstance(stop, Stay)
    assert (trip.end, stop.start, stop.end) == (525, 525, 1200)
