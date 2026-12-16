from __future__ import annotations

import pytest

from route_timeline.day import Zone
from route_timeline.places import Stop, places
from route_timeline.timeline import distance


def test_group_visits_from_every_tracker() -> None:
    entities = ["person.d", "person.b", "person.a", "person.c"]
    stops = [stop(entity, index * 5000, index * 20, "Ralphs") for index, entity in enumerate(entities)]
    stops.append(stop("person.a", 30000, 100))
    (place,) = places(stops, 120, ())
    assert (place["visits"], place["name"], place["trackers"]) == (5, "Ralphs", sorted(entities))
    assert place["center"][1] == pytest.approx(1 + 44 / 111195)


def stop(entity: str, start: float, north: float, name: str | None = None, end: float | None = None) -> Stop:
    return Stop(
        entity=entity, start=start, end=start + 600 if end is None else end, center=(1, 1 + north / 111195), name=name
    )


def test_skip_single_visits() -> None:
    assert places([stop("person.a", 0, 0), stop("person.a", 5000, 500)], 120, ()) == []


@pytest.mark.parametrize(
    ("north", "radius"),
    [pytest.param([0, 50], 100, id="stop-radius"), pytest.param([0, 99, 148, 181], 107, id="spread")],
)
def test_zone_radius(north: list[int], radius: float) -> None:
    (place,) = places([stop("person.a", index * 5000, offset) for index, offset in enumerate(north)], 100, ())
    assert place["radius"] == pytest.approx(radius, abs=0.5)


def test_stay_across_midnight_is_one_visit() -> None:
    stops = [stop("person.a", 0, 0, end=86400), stop("person.a", 86400, 10, "Home"), stop("person.a", 99999, 0)]
    (place,) = places(stops, 120, ())
    assert (place["visits"], place["name"]) == (2, "Home")


def test_people_arriving_together_are_one_outing() -> None:
    together = [stop("person.a", 0, 0), stop("person.b", 300, 10)]
    assert places(together, 120, ()) == []
    (place,) = places([*together, stop("person.a", 5000, 0), stop("person.b", 5000, 0)], 120, ())
    assert (place["visits"], place["trackers"]) == (2, ["person.a", "person.b"])


def test_unnamed_place() -> None:
    (place,) = places([stop("person.a", 0, 0), stop("person.a", 5000, 0)], 120, ())
    assert place["name"] is None


def test_tied_names_pick_the_first_alphabetically() -> None:
    (place,) = places([stop("person.a", 0, 0, "Gym"), stop("person.a", 5000, 0, "Café")], 120, ())
    assert place["name"] == "Café"


def test_stop_joins_the_nearest_place() -> None:
    (place,) = places([stop("person.a", 0, 0), stop("person.a", 5000, 150), stop("person.a", 9000, 90)], 100, ())
    assert place["center"][1] == pytest.approx(1 + 120 / 111195)


def test_stop_at_the_radius_joins() -> None:
    first, second = stop("person.a", 0, 0), stop("person.a", 5000, 100)
    assert [place["visits"] for place in places([first, second], distance(first.center, second.center), ())] == [2]


def test_merge_places_whose_centers_drift_together() -> None:
    stops = [stop("person.a", index * 5000, north) for index, north in enumerate([0, 150, 70, 75, 80])]
    assert [place["visits"] for place in places(stops, 100, ())] == [5]


def test_result_does_not_depend_on_order() -> None:
    stops = [stop("person.a", index * 5000, north) for index, north in enumerate([0, 150, 90, 260, 140, 10])]
    assert places(stops, 100, ()) == places(stops[::-1], 100, ())


def test_most_visited_first() -> None:
    stops = [stop("person.a", index * 5000, north) for index, north in enumerate([1000, 0, 0, 1000, 0, 0])]
    assert [place["visits"] for place in places(stops, 100, ())] == [4, 2]


@pytest.mark.parametrize(
    ("north", "grow", "visits"),
    [
        pytest.param(0, 150, [], id="center-inside"),
        pytest.param(140, 1, [], id="overlapping"),
        pytest.param(140, 0, [2], id="touching"),
    ],
)
def test_skip_places_overlapping_a_zone(north: int, grow: float, visits: list[int]) -> None:
    stops = [stop("person.a", 0, north), stop("person.a", 5000, north)]
    (place,) = places(stops, 100, ())
    # The zone reaches exactly to the place's edge, or a meter past it.
    zones = (Zone(name="Home", center=(1, 1), radius=distance((1, 1), place["center"]) - place["radius"] + grow),)
    assert [place["visits"] for place in places(stops, 100, zones)] == visits


def test_outing_lasts_until_its_longest_stop_ends() -> None:
    stops = [stop("person.a", 0, 0, end=1000), stop("person.b", 100, 0, end=200), stop("person.c", 500, 0)]
    assert places(stops, 100, ()) == []
