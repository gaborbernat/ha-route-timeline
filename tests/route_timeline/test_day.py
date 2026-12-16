from __future__ import annotations

from dataclasses import replace
from itertools import pairwise, starmap
from math import cos, radians
from typing import Final, cast

import pytest

from route_timeline.day import Route, Samples, Visit, Zone, day, link, zone_name
from route_timeline.timeline import ENGINE_VERSION, Fix, Settings, distance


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


@pytest.mark.parametrize(
    ("center", "expected"),
    [
        pytest.param((2, 1), "Gallery", id="nearest"),
        pytest.param((2, 1.002), "District", id="larger"),
        pytest.param((2, 1.01), None, id="outside"),
    ],
)
def test_zone_name(center: tuple[float, float], expected: str | None) -> None:
    zones = [Zone(name="District", center=(2, 1.001), radius=300), Zone(name="Gallery", center=(2, 1), radius=50)]
    assert zone_name(center, zones) == expected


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


def route(points: list[tuple[int, float, float]], activity: str | None = "Driving", latitude: float = 1) -> Route:
    # Points are (seconds, meters east, meters north) from a fixed origin.
    path = [(1 + east / 111195 / cos(radians(latitude)), latitude + north / 111195) for _, east, north in points]
    times = [time for time, _, _ in points]
    return Route(
        start=times[0],
        end=times[-1],
        path=path,
        times=[now - then for then, now in pairwise([times[0], *times])],
        accuracy=[0] * len(points),
        distance_m=sum(starmap(distance, pairwise(path))),
        activity=activity,
    )


_CAR: Final[Route] = route([(time, 0, time * 10) for time in range(0, 1201, 60)])
_STOP: Final[Visit] = Visit(start=-10, end=0, center=(1, 1), zone=None, place=None)


@pytest.mark.parametrize(
    "trip",
    [
        pytest.param(route([(time, 20, time * 10 - 300) for time in range(30, 1231, 120)], None), id="lagging"),
        pytest.param(route([(-100, 0, -1000), (1300, 0, 13000)], None), id="no-fix-during-drive"),
        pytest.param(route([(-250, 0, -500), (1450, 0, 12500)], None), id="no-fix-during-drive-lagging"),
        pytest.param(
            route([(time, 0, time * 10) for time in range(0, 1201, 5)], None), id="phone-reporting-every-few-seconds"
        ),
        pytest.param(
            route([(300, 0, 0), (600, 0, 6000), (900, 0, 9000), (1200, 0, 12000)], None), id="phone-noticed-late"
        ),
        # Both stay fixes lag the car by minutes, and only one fix falls in between.
        pytest.param(route([(200, 0, 0), (600, 0, 6000), (1400, 0, 12000)], None), id="phone-noticed-both-late"),
        pytest.param(
            route([(-250, 0, -100), *((time, 0, time * 10) for time in range(0, 1201, 120))], "Walking"),
            id="short-walk-to-the-car",
        ),
        pytest.param(
            route([*((time, 0, time * 10) for time in range(0, 1201, 120)), (1450, 0, 12100)], None),
            id="short-walk-from-the-car",
        ),
    ],
)
def test_link_ride_to_vehicle(trip: Route) -> None:
    snapshot: dict[str, list[Visit | Route]] = {"person.a": [_STOP, trip], "device_tracker.car": [_STOP, _CAR]}
    linked = link(snapshot, ["device_tracker.car", "device_tracker.bike"])
    assert linked == {
        "person.a": [_STOP, {**trip, "vehicle": "device_tracker.car", "activity": "Driving"}],
        "device_tracker.car": [_STOP, {**_CAR, "riders": ["person.a"]}],
    }
    assert "vehicle" not in trip
    assert "riders" not in _CAR


@pytest.mark.parametrize(
    "trip",
    [
        pytest.param(route([(time, 2000, time * 10) for time in range(0, 1201, 120)]), id="other-road"),
        pytest.param(route([(time, 450, time * 10) for time in range(0, 1201, 120)]), id="parallel-road"),
        pytest.param(route([(1300, 0, 12000), (1500, 0, 14000)]), id="after"),
        pytest.param(
            route([(0, 0, 0), (450, 0, 600), (900, 0, 1200), (1350, 0, 600), (1800, 0, 0)], "Walking"),
            id="loop-walk-from-the-same-start",
        ),
        pytest.param(
            route([(time, 0, (time - 240) * 10) for time in range(240, 1441, 60)]), id="another-car-four-minutes-behind"
        ),
        pytest.param(route([(time, 15, time * 5) for time in range(0, 1201, 30)], "Cycling"), id="slower-on-its-road"),
        pytest.param(
            route([(0, 0, 0), (240, 0, 2400), (480, 0, 4800), (720, 0, 7200), (960, 1000, 9600), (1200, 1000, 12000)]),
            id="apart-a-third-of-the-time",
        ),
        pytest.param(route([(-400, 0, -1000), (1300, 0, 13000)], "Walking"), id="no-fix-during-drive-set-off-earlier"),
        pytest.param(route([(-100, 0, 0), (600, 0, 6000), (1600, 0, 12000)]), id="one-fix-during-drive-arrived-later"),
        pytest.param(
            route([(-1800, 2000, 12000), (1200, 0, 12000)], "Walking"), id="sparse-walk-home-as-the-car-arrives"
        ),
        pytest.param(route([(time, 0, time * 10) for time in range(0, 1201, 120)], "Bike"), id="phone-says-bike"),
        pytest.param(route([(time, 0, time * 10) for time in range(0, 1201, 120)], "Running"), id="phone-says-running"),
    ],
)
def test_keep_trip_apart_from_vehicle(trip: Route) -> None:
    snapshot: dict[str, list[Visit | Route]] = {"person.a": [_STOP, trip], "device_tracker.car": [_STOP, _CAR]}
    assert link(snapshot, ["device_tracker.car"]) == snapshot


def test_link_ride_across_a_missed_stop() -> None:
    # The car reported no activity on the way there, so the longer drive back names the ride.
    there = route([(0, 0, 0), (300, 0, 3000), (600, 0, 6000)], None)
    back = route([(1800, 0, 6000), (2100, 0, 3000), (2400, 0, 0), (2700, 0, 0)])
    # The phone missed the stop between the drives, so one trip spans both.
    trip = route([(0, 0, 0), (600, 0, 6000), (1200, 0, 6000), (2100, 0, 3000), (2400, 0, 0), (2700, 0, 0)], "Walking")
    snapshot: dict[str, list[Visit | Route]] = {"device_tracker.car": [there, back], "person.a": [trip]}
    linked = link(snapshot, {"device_tracker.car"})
    assert list(linked) == ["device_tracker.car", "person.a"]
    assert [(row.get("vehicle"), row.get("activity")) for row in linked["person.a"]] == [
        ("device_tracker.car", "Driving")
    ]
    assert [drive.get("riders") for drive in linked["device_tracker.car"]] == [["person.a"], ["person.a"]]


@pytest.mark.parametrize(
    "vehicles",
    [
        pytest.param(["car.b", "car.c", "car.a"], id="shuffled"),
        pytest.param(["car.a", "car.c", "car.b"], id="sorted-but-one"),
    ],
)
def test_link_picks_the_car_driven_alongside(vehicles: list[str]) -> None:
    trip = route([(time, 0, time * 10) for time in range(0, 1201, 120)], None)
    # Car A drove 250 m off the trip and car B left five minutes later, so only car C drove it.
    farther = route([(time, 250, time * 10) for time in range(0, 1201, 60)])
    later = route([(time, 0, (time - 300) * 10) for time in range(300, 1501, 60)])
    snapshot: dict[str, list[Visit | Route]] = {
        "person.a": [trip],
        "person.b": [trip],
        "car.a": [farther],
        "car.b": [later],
        "car.c": [_CAR],
    }
    linked = link(snapshot, vehicles)
    assert [row.get("vehicle") for row in linked["person.a"]] == ["car.c"]
    assert [linked[car][0].get("riders") for car in ("car.a", "car.b", "car.c")] == [
        None,
        None,
        ["person.a", "person.b"],
    ]


def test_link_follows_a_sparse_car_between_its_fixes() -> None:
    car = route([(0, 0, 0), (1200, 0, 12000)])
    trip = route([(time, 0, time * 10) for time in range(0, 1201, 120)], None)
    linked = link({"person.a": [trip], "device_tracker.car": [car]}, ["device_tracker.car"])
    assert linked["person.a"][0].get("vehicle") == "device_tracker.car"


@pytest.mark.parametrize("default", ["driving", " Driving ", "Automotive"])
def test_default_activity_names_every_slow_drive(settings: Settings, default: str) -> None:
    # A car crawling through traffic at 4 km/h is still driving.
    fixes = [Fix(time=t, position=(5, 1 + t * 1.1 / 111195), accuracy=1) for t in range(0, 1201, 30)]
    car = replace(settings, default_activity=default)
    assert [row.get("activity") for row in day(Samples(fixes=fixes, activities=[], places=[]), car, [], 0, 1200)] == [
        "Driving"
    ]


def test_reported_activity_wins_over_the_default(settings: Settings) -> None:
    fixes = [Fix(time=t, position=(5, 1 + t * 10 / 111195), accuracy=1) for t in range(0, 1201, 30)]
    car = replace(settings, default_activity="Driving")
    reported = Samples(fixes=fixes, activities=[(0, "Train")], places=[])
    assert [row.get("activity") for row in day(reported, car, [], 0, 1200)] == ["Train"]


def test_link_none_of_two_cars_that_drove_alike() -> None:
    trip = route([(time, 0, time * 10) for time in range(0, 1201, 120)], None)
    snapshot: dict[str, list[Visit | Route]] = {"person.a": [trip], "car.a": [_CAR], "car.b": [_CAR]}
    assert link(snapshot, ["car.a", "car.b"]) == snapshot


def test_keep_walk_that_ends_where_the_car_sets_off() -> None:
    walk = route([(time, 0, time - 900) for time in range(0, 901, 10)], "Walking")
    car = route([(time, 0, (time - 840) * 10) for time in range(840, 2041, 60)])
    snapshot: dict[str, list[Visit | Route]] = {"person.a": [walk], "car.a": [car]}
    assert link(snapshot, ["car.a"]) == snapshot


@pytest.mark.parametrize(
    ("car", "cut"),
    [
        pytest.param(_CAR, -60, id="car-reporting-every-minute"),
        pytest.param(route([(0, 0, 0), (1200, 0, 12000)]), -300, id="car-reporting-rarely"),
    ],
)
def test_split_walk_off_the_ride(car: Route, cut: int) -> None:
    walk = [(time, 0, time) for time in range(-2400, 0, 240)]
    ride = [(time, 0, time * 10) for time in range(0, 1201, 60)]
    # The ride starts one car report before the car set off, at most five minutes. Both cuts fall between two walk
    # fixes, and are as poor as the worse of them.
    accuracy = [*([5] * (len(walk) - 2)), 30, 30, *([10] * len(ride))]
    trip = Route(**{**route([*walk, *ride], "Walking"), "accuracy": accuracy})
    first, second = cast("list[Route]", link({"person.a": [trip], "car.a": [car]}, ["car.a"])["person.a"])
    assert [(row["start"], row["end"], row.get("vehicle"), row["activity"]) for row in (first, second)] == [
        (-2400, cut, None, "Walking"),
        (cut, 1200, "car.a", "Driving"),
    ]
    assert (first["path"][-1], first["accuracy"][-1]) == (second["path"][0], 30)
    assert (sum(first["times"]), sum(second["times"])) == (cut + 2400, 1200 - cut)
    assert first["distance_m"] + second["distance_m"] == pytest.approx(trip["distance_m"], abs=1e-6)
    assert "sparse" not in first
    assert "sparse" not in second


def test_split_ride_of_a_sparse_walk() -> None:
    # The phone reported once during the drive, then ended the trip with it: a walk to the car, then the ride.
    # Point times are whole seconds from a start that is not, so the last point falls short of the trip's end.
    shape = route([(-1500, 0, -1500), (-300, 0, -300), (500, 0, 5000), (1300, 0, 12000)], "Walking")
    trip = Route(**{**shape, "start": -1500.4, "accuracy": [5, 5, 40, 10]})
    walk, ride = cast("list[Route]", link({"person.a": [trip], "car.a": [_CAR]}, ["car.a"])["person.a"])
    # Only the walk keeps part of the 20-minute gap between the first two fixes.
    assert (walk["start"], walk.get("vehicle"), walk["accuracy"], walk.get("sparse")) == (
        -1500.4,
        None,
        [5, 5, 40],
        True,
    )
    assert (ride["start"], ride.get("vehicle"), ride["accuracy"], ride.get("sparse")) == (
        -60,
        "car.a",
        [40, 40, 10],
        None,
    )


def test_split_parts_stay_stale() -> None:
    # A stale archived walk split at a ride keeps the mark on both parts, so the card still says how they were computed.
    walk = [(time, 0, time) for time in range(-2400, 0, 240)]
    trip = Route(**{
        **route([*walk, *((time, 0, time * 10) for time in range(0, 1201, 60))], "Walking"),
        "archived": "stale",
    })
    parts = link({"person.a": [trip], "car.a": [_CAR]}, ["car.a"])["person.a"]
    assert [(row.get("vehicle"), row.get("archived")) for row in parts] == [(None, "stale"), ("car.a", "stale")]


def test_flag_a_part_that_keeps_a_sliver_of_a_gap() -> None:
    # The phone fell silent for 1000 s until the car set off, so the ride keeps only the gap's last minute.
    walk = [(time, 0, time + 1000) for time in range(-2000, -999, 100)]
    trip = route([*walk, *((time, 0, time * 10) for time in range(0, 1201, 60))], "Walking")
    first, second = cast("list[Route]", link({"person.a": [trip], "car.a": [_CAR]}, ["car.a"])["person.a"])
    assert [(row["start"], row.get("sparse")) for row in (first, second)] == [(-2000, True), (-60, True)]


def test_link_ride_far_north() -> None:
    # At 60 degrees north a degree of longitude spans half the meters it does at the equator.
    car = route([(time, 0, time * 10) for time in range(0, 1201, 60)], latitude=60)
    trip = route([(time, 200, time * 10) for time in range(0, 1201, 120)], None, latitude=60)
    linked = link({"person.a": [trip], "car.a": [car]}, ["car.a"])
    assert [row.get("vehicle") for row in linked["person.a"]] == ["car.a"]


@pytest.mark.parametrize(
    ("defaulted", "reported", "activity"),
    [
        # The sensor said driving all along, even for the slow walk to the car.
        pytest.param(set(), [], None, id="stale-label"),
        pytest.param(set(), [(0, "walking"), (2340, "in_vehicle")], "Walking", id="sensor-said-walking"),
        pytest.param({"person.a"}, [], "Driving", id="tracker-default"),
    ],
)
def test_name_walk_off_the_ride_by_its_speed(
    defaulted: set[str], reported: list[tuple[int, str]], activity: str | None
) -> None:
    walk = [(time, 0, time) for time in range(-2400, 0, 240)]
    trip = Route(**route([*walk, *((time, 0, time * 10) for time in range(0, 1201, 60))]), reported=reported)
    first, second = cast(
        "list[Route]", link({"person.a": [trip], "car.a": [_CAR]}, ["car.a"], defaulted=defaulted)["person.a"]
    )
    assert [(row.get("vehicle"), row["activity"]) for row in (first, second)] == [
        (None, activity),
        ("car.a", "Driving"),
    ]


@pytest.mark.parametrize(
    ("activities", "reported"),
    [
        pytest.param(
            [(-60, "walking"), (300, "in_vehicle"), (2000, "still")],
            [(0, "walking"), (300, "in_vehicle")],
            id="changed",
        ),
        pytest.param([(-60, "in_vehicle")], None, id="one-mode"),
    ],
)
def test_keep_the_modes_of_a_trip(
    settings: Settings, activities: list[tuple[float, str]], reported: list[tuple[int, str]] | None
) -> None:
    fixes = [Fix(time=t, position=(5, 1 + t * 10 / 111195), accuracy=1) for t in range(0, 1201, 30)]
    rows = day(Samples(fixes=fixes, activities=activities, places=[]), settings, [], 0, 1200)
    assert [row.get("reported") for row in rows] == [reported]


@pytest.mark.parametrize(
    ("points", "spans"),
    [
        pytest.param(
            [(-400, 0, -400), *((time, 0, time * 10) for time in range(0, 1201, 60))],
            [(-400, -60, None), (-60, 1200, "car.a")],
            id="walk-to-the-car",
        ),
        pytest.param(
            [*((time, 0, time * 10) for time in range(0, 1201, 60)), (1600, 0, 12400)],
            [(0, 1260, "car.a"), (1260, 1600, None)],
            id="walk-from-the-car",
        ),
    ],
)
def test_split_a_walk_longer_than_the_lag(
    points: list[tuple[int, float, float]], spans: list[tuple[int, int, str | None]]
) -> None:
    # Over five minutes from the car's own departure or arrival, the walk is a trip of its own.
    parts = cast("list[Route]", link({"person.a": [route(points, "Walking")], "car.a": [_CAR]}, ["car.a"])["person.a"])
    assert [(row["start"], row["end"], row.get("vehicle")) for row in parts] == spans


def test_engine_version_tracks_output(settings: Settings) -> None:
    # Archived days record ENGINE_VERSION. A change that alters this day must raise it in the same commit.
    fixes = [
        *(Fix(time=t, position=(2, 1), accuracy=5) for t in range(0, 1201, 120)),
        *(Fix(time=1200 + t, position=(2, 1 + t / 100_000), accuracy=5) for t in range(60, 601, 60)),
        *(Fix(time=1800 + t, position=(2, 1.006), accuracy=5) for t in range(0, 1201, 120)),
    ]
    samples = Samples(fixes=fixes, activities=[], places=[(0, "not_home, Ralphs, supermarket")])
    assert (ENGINE_VERSION, day(samples, settings, [], 0, 3000)) == (
        4,
        [
            {"start": 0, "end": 1260, "center": (2, pytest.approx(1.00005)), "zone": None, "place": "Ralphs"},
            {
                "start": 1260,
                "end": 1680,
                "path": [(2, pytest.approx(1 + step * 0.0006)) for step in range(1, 9)],
                "times": [0, 60, 60, 60, 60, 60, 60, 60],
                "accuracy": [5] * 8,
                "distance_m": pytest.approx(467.02, abs=0.01),
                "activity": "Walking",
            },
            {
                "start": 1680,
                "end": 3000,
                "center": (2, pytest.approx(1.005871, abs=1e-6)),
                "zone": None,
                "place": "Ralphs",
            },
        ],
    )
