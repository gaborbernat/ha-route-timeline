"""Local calendar days cut from a continuous track."""

from __future__ import annotations

__lazy_modules__ = [
    "bisect",
    "itertools",
    "math",
    "operator",
    f"{__spec__.parent}.timeline",  # ty: ignore[missing-union-attribute]  # Imported packages have a spec.
]

import itertools
import re
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, replace
from itertools import pairwise
from math import cos, radians, sqrt
from operator import itemgetter
from typing import TYPE_CHECKING, Final, NotRequired, TypedDict, TypeGuard

from .timeline import Changes, Fix, Position, Settings, Stay, Trip, activity, distance, interpolate, mode, timeline

if TYPE_CHECKING:
    from collections.abc import Collection, Mapping, Sequence

# A sensor that is offline reports nothing. Unknown is a real activity reading, since Android reports it when it cannot
# tell the activity, but it names no place.
_OFFLINE: Final[frozenset[str]] = frozenset({"", "unavailable"})
_UNKNOWN: Final[frozenset[str]] = _OFFLINE | {"unknown"}
_TRACKER: Final[frozenset[str]] = frozenset({"not_home", "away"})
_CATEGORY: Final[re.Pattern[str]] = re.compile(
    r"""
    [a-z]+         # an OpenStreetMap tag value such as "supermarket"
    (?:_[a-z]+)*   # or "fast_food"
    """,
    re.VERBOSE,
)
# A phone and a car tracker notice the same departure or arrival up to a few minutes apart.
_LAG_S: Final[int] = 300
_SPARSE_GAP_S: Final[int] = 900
_HOUSE: Final[re.Pattern[str]] = re.compile(
    r"""
    \d+            # a house number
    (?:[-/]\d+)*   # or a range such as 21943-21947
    [A-Za-z]?      # with an optional unit letter, as in 12B
    """,
    re.VERBOSE,
)


@dataclass(frozen=True, slots=True, kw_only=True)
class Samples:
    fixes: Sequence[Fix]
    activities: Changes
    places: Changes


@dataclass(frozen=True, slots=True, kw_only=True)
class Zone:
    name: str
    center: Position
    radius: float


def day(samples: Samples, settings: Settings, zones: Sequence[Zone], start: float, end: float) -> list[Visit | Route]:
    # An offline activity sensor keeps the last known activity rather than splitting the trip.
    online = replace(samples, activities=[change for change in samples.activities if change[1] not in _OFFLINE])
    return _clip(list(timeline(online.fixes, online.activities, settings)), online, zones, start, end)


def _clip(
    segments: Sequence[Stay | Trip], samples: Samples, zones: Sequence[Zone], start: float, end: float
) -> list[Visit | Route]:
    result: list[Visit | Route] = []
    for segment in segments:
        left = max(start, segment.start)
        right = min(end, segment.end)
        if left >= right:
            continue
        if isinstance(segment, Stay):
            result.append(
                Visit(
                    start=left,
                    end=right,
                    center=(round(segment.center[0], 5), round(segment.center[1], 5)),
                    zone=zone_name(segment.center, zones),
                    place=_place(samples.places, segment),
                )
            )
        else:
            result.append(_route(segment, samples.activities, left, right))
    return result


class Visit(TypedDict):
    start: float
    end: float
    center: Position
    zone: str | None
    place: str | None
    # Set on an archived day computed by another engine version or with other settings.
    archived: NotRequired[str]


def zone_name(center: Position, zones: Sequence[Zone]) -> str | None:
    matches = [(distance(center, zone.center), zone) for zone in zones]
    nearest = min((pair for pair in matches if pair[0] <= pair[1].radius), key=itemgetter(0), default=None)
    return nearest[1].name if nearest else None


def _place(places: Changes, stay: Stay) -> str | None:
    index = bisect_right(places, stay.start, key=itemgetter(0))
    duration: dict[str, float] = {}
    for offset in range(max(0, index - 1), len(places)):
        time, state = places[offset]
        if time >= stay.end:
            break
        until = places[offset + 1][0] if offset + 1 < len(places) else stay.end
        if name := _name(state):
            duration[name] = duration.get(name, 0) + min(until, stay.end) - max(time, stay.start)
    return max(duration, key=duration.__getitem__, default=None)


def _name(state: str) -> str | None:
    # The places integration joins its display options into one state, such as "not_home, Ralphs, supermarket, 20060,
    # Ventura Boulevard". Keep the name a person would use: drop the tracker state and the OpenStreetMap category that
    # comes right before the address, and join a house number to its street.
    parts = [
        part for piece in state.split(",") if (part := piece.strip()) and part.casefold() not in _UNKNOWN | _TRACKER
    ]
    names = [part for index, part in enumerate(parts) if not _category(parts, index)]
    match names:
        case []:
            return None
        case [number, street, *_] if _HOUSE.fullmatch(number) and not _HOUSE.fullmatch(street):
            return f"{number} {street}"
    return names[0]


def _category(parts: list[str], index: int) -> bool:
    # Places puts the category before the address, so a lowercase field followed by anything is one. A lone lowercase
    # state such as "work" is a name.
    return bool(_CATEGORY.fullmatch(parts[index])) and index + 1 < len(parts)


def _route(trip: Trip, activities: Changes, start: float, end: float) -> Route:
    # A trip's first and last fixes belong to the stays around it, so their times are clamped to the trip.
    points: list[tuple[float, Position, float]] = []
    length = 0.0
    for before, after in pairwise(trip.path):
        left = max(trip.start, before.time)
        right = min(trip.end, after.time)
        if right <= start or left >= end:
            continue
        low = (max(start, left) - left) / (right - left)
        high = (min(end, right) - left) / (right - left)
        # A point cut between two fixes is no better than the worse of them.
        between = max(before.accuracy, after.accuracy)
        if not points:
            accuracy = before.accuracy if low == 0 else between
            points.append((max(start, left), interpolate(before.position, after.position, low), accuracy))
        accuracy = after.accuracy if high == 1 else between
        points.append((min(end, right), interpolate(before.position, after.position, high), accuracy))
        length += distance(before.position, after.position) * (high - low)
    moments = [round(time - start) for time, _, _ in points]
    route = _flagged(
        Route(
            start=start,
            end=end,
            path=[(round(lon, 5), round(lat, 5)) for _, (lon, lat), _ in points],
            times=[now - then for then, now in pairwise([0, *moments])],
            accuracy=[round(accuracy) for _, _, accuracy in points],
            distance_m=length,
            activity=trip.activity,
        ),
        trip,
    )
    # A trip that the sensor saw change mode keeps the changes, so a part split off it later is named by its own.
    index = bisect_right(activities, start, key=itemgetter(0))
    seen = [(start, activities[index - 1][1])] if index else []
    seen += itertools.takewhile(lambda change: change[0] < end, activities[index:])
    if len({state for _, state in seen}) > 1:
        route["reported"] = [(round(time - start), state) for time, state in seen]
    return route


def _flagged(route: Route, trip: Trip) -> Route:
    # A sparse tracker can drop whole stops inside a long silence, which the card warns about.
    start, end = route["start"], route["end"]
    if any(min(after.time, end) - max(before.time, start) >= _SPARSE_GAP_S for before, after in pairwise(trip.path)):
        route["sparse"] = True
    return route


class Route(TypedDict):
    start: float
    end: float
    path: list[Position]
    # Path points are rounded to about a meter, times are whole seconds since the previous point (the first one since
    # start), and accuracy is in whole meters, where 0 means the tracker did not report it: small numbers keep a 30-day
    # payload small.
    times: list[int]
    accuracy: list[int]
    distance_m: float
    activity: str | None
    sparse: NotRequired[bool]
    vehicle: NotRequired[str]
    riders: NotRequired[list[str]]
    reported: NotRequired[list[tuple[int, str]]]
    archived: NotRequired[str]


def link(
    snapshot: Mapping[str, list[Visit | Route]], vehicles: Collection[str], *, defaulted: Collection[str] = frozenset()
) -> dict[str, list[Visit | Route]]:
    # A person's trip that a vehicle drove at the same times and places was a ride in it. The vehicle's drives get the
    # riders, so the vehicle's row can name them.
    drives = {
        vehicle: [_Drive(route=row, points=_timed(row)) for row in snapshot.get(vehicle, []) if _moving(row)]
        for vehicle in sorted(vehicles)
    }
    riders: dict[int, set[str]] = {}
    result: dict[str, list[Visit | Route]] = {}
    for entity, rows in snapshot.items():
        if entity not in drives:
            result[entity] = [
                part
                for row in rows
                for part in (
                    _linked(row, entity, drives, riders, defaulted=entity in defaulted) if _moving(row) else [row]
                )
            ]
    for vehicle in drives.keys() & snapshot.keys():
        result[vehicle] = [
            _carried(row, riders[id(row)]) if _moving(row) and id(row) in riders else row for row in snapshot[vehicle]
        ]
    return {entity: result[entity] for entity in snapshot}


@dataclass(frozen=True, slots=True, kw_only=True)
class _Drive:
    route: Route
    points: list[tuple[float, Position]]


def _timed(route: Route) -> list[tuple[float, Position]]:
    moments = itertools.accumulate(route["times"], initial=route["start"])
    return list(zip(itertools.islice(moments, 1, None), route["path"], strict=True))


def _moving(row: Visit | Route) -> TypeGuard[Route]:
    return "path" in row


def _linked(
    trip: Route, entity: str, drives: Mapping[str, list[_Drive]], riders: dict[int, set[str]], *, defaulted: bool
) -> list[Route]:
    # A phone that named the trip a run or a bike ride knows the person moved under their own power. A walk is
    # different: phones often keep one walking trip for a walk to the car and the drive.
    if mode(trip["activity"] or "") in {"Running", "Bike"} or (match := _ride(trip, drives)) is None:
        return [trip]
    vehicle, used = match
    for drive in used:
        riders.setdefault(id(drive.route), set()).add(entity)
    # Only the part the car drove is the ride, widened by the time the car takes to report at either end. A part left
    # over shorter than the lag is the phone noticing the ride late, so it stays in the ride.
    first, last = used[0], used[-1]
    start, end = first.route["start"], last.route["end"]
    start = trip["start"] if start - trip["start"] < _LAG_S else start - _interval(first.points[:2])
    end = trip["end"] if trip["end"] - end < _LAG_S else end + _interval(last.points[-2:])
    ride = trip.copy() if (start, end) == (trip["start"], trip["end"]) else _cut(trip, start, end)
    ride["vehicle"] = vehicle
    ride["activity"] = max(used, key=lambda drive: _overlap(trip, drive.route)).route["activity"] or trip["activity"]
    # The rest is a trip of its own, named as any trip is by its speed and the sensor's modes over it: the phone's
    # label for the whole trip often describes the ride. A tracker's default activity names every trip it makes.
    before = [_cut(trip, trip["start"], start)] if start > trip["start"] else []
    after = [_cut(trip, end, trip["end"])] if end < trip["end"] else []
    if not defaulted:
        for part in (*before, *after):
            part["activity"] = _named(part, trip)
    parts = [*before, ride, *after]
    # Rounding the cut points shifts the parts' lengths, so they share the trip's distance in proportion.
    if len(parts) > 1 and (length := sum(part["distance_m"] for part in parts)):
        for part in parts:
            part["distance_m"] *= trip["distance_m"] / length
    return parts


def _ride(trip: Route, drives: Mapping[str, list[_Drive]]) -> tuple[str, list[_Drive]] | None:
    # The car's drives within the trip count as one route, since a phone can miss the stop between them. When two
    # vehicles fit equally well, the ride cannot be told apart, so it links to neither.
    duration = trip["end"] - trip["start"]
    person = _timed(trip)
    scored: list[tuple[tuple[float, float], str, list[_Drive]]] = []
    for vehicle, rows in drives.items():
        used = [drive for drive in rows if _overlap(trip, drive.route) > 0]
        overlap = sum(_overlap(trip, drive.route) for drive in used)
        if not used or overlap * 2 < min(duration, sum(drive.route["end"] - drive.route["start"] for drive in used)):
            continue
        if (gap := _apart(trip, person, used)) is not None:
            scored.append(((overlap / duration, -gap), vehicle, used))
    scored.sort(key=itemgetter(0), reverse=True)
    if not scored or (len(scored) > 1 and scored[0][0] == scored[1][0]):
        return None
    return scored[0][1], scored[0][2]


def _apart(trip: Route, person: list[tuple[float, Position]], drives: list[_Drive]) -> float | None:
    # Each phone fix while both moved must lie on the car's path near that moment, so a walk that only starts and ends
    # where the car did does not match. A phone notes the start and end of a ride late, so its first and last fixes
    # may lag the car by minutes, while the fixes between them keep pace. Returns the mean distance, or None when the
    # two were too often apart.
    near_m, share, pace_s = 300, 0.75, 90
    first, last = person[0][0], person[-1][0]
    low, high = drives[0].route["start"], drives[-1].route["end"]
    # With too few fixes during the drive to follow it, the trip itself must end with the drive, and with none must
    # also begin with it, since a walk past the car's route has fixes only at its own ends.
    # The trip's own first and last fixes belong to the stays around it, so they say nothing about the drive.
    fixes = sum(low <= time <= high and first < time < last for time, _ in person)
    if (fixes <= 1 and abs(trip["end"] - high) > _LAG_S) or (not fixes and abs(trip["start"] - low) > _LAG_S):
        return None
    distances = []
    for drive in drives:
        start, end = max(trip["start"], drive.route["start"]), min(trip["end"], drive.route["end"])
        window = person[bisect_left(person, start, key=itemgetter(0)) : bisect_right(person, end, key=itemgetter(0))]
        samples = [
            (time, position, _LAG_S if time in {first, last} else pace_s) for time, position in _spaced(window)
        ] or [(time, _position(person, time), _LAG_S) for time in (start, end)]
        distances.extend(_off(position, _stretch(drive.points, time, lag)) for time, position, lag in samples)
    if sum(gap <= near_m for gap in distances) < share * len(distances):
        return None
    return sum(distances) / len(distances)


def _spaced(points: list[tuple[float, Position]]) -> list[tuple[float, Position]]:
    # A phone reporting every second tells no more about a ride than one fix every ten seconds, at ten times the cost.
    kept: list[tuple[float, Position]] = []
    gap_s = 10
    for point in points:
        if not kept or point[0] - kept[-1][0] >= gap_s:
            kept.append(point)
    return kept


def _position(points: list[tuple[float, Position]], time: float) -> Position:
    index = bisect_right(points, time, key=itemgetter(0))
    if index == 0:
        return points[0][1]
    if index == len(points):
        return points[-1][1]
    (before, start), (after, end) = points[index - 1], points[index]
    return interpolate(start, end, (time - before) / (after - before))


def _off(point: Position, path: list[Position]) -> float:
    # Over a few kilometers the ground is flat enough to measure in degrees, with longitude scaled by latitude, at
    # 111,195 m to a degree.
    scale = cos(radians(point[1]))
    return sqrt(min(_squared(point, start, end, scale) for start, end in pairwise(path))) * 111_195


def _squared(point: Position, start: Position, end: Position, scale: float) -> float:
    east, north = (end[0] - start[0]) * scale, end[1] - start[1]
    across, up = (point[0] - start[0]) * scale, point[1] - start[1]
    length = east * east + north * north
    along = min(1, max(0, (across * east + up * north) / length)) if length else 0
    return (across - along * east) ** 2 + (up - along * north) ** 2


def _stretch(points: list[tuple[float, Position]], time: float, lag: float) -> list[Position]:
    inside = points[
        bisect_right(points, time - lag, key=itemgetter(0)) : bisect_left(points, time + lag, key=itemgetter(0))
    ]
    return [_position(points, time - lag), *(point for _, point in inside), _position(points, time + lag)]


def _interval(points: list[tuple[float, Position]]) -> float:
    return min(_LAG_S, points[-1][0] - points[0][0])


def _cut(route: Route, start: float, end: float) -> Route:
    points = _timed(route)
    # Point times are whole seconds, so a point within a second of a cut is the cut's own point.
    inside = [index for index, (time, _) in enumerate(points) if start + 1 <= time <= end - 1]
    # A cut between two points is no better than the worse of them, as in a day's edge.
    (first, first_accuracy), (last, last_accuracy) = (_edge(points, route["accuracy"], time) for time in (start, end))
    timed = [(start, first), *(points[index] for index in inside), (end, last)]
    moments = [round(time - start) for time, _ in timed]
    path = [(round(lon, 5), round(lat, 5)) for _, (lon, lat) in timed]
    part = Route(
        start=start,
        end=end,
        path=path,
        times=[now - then for then, now in pairwise([0, *moments])],
        accuracy=[first_accuracy, *(route["accuracy"][index] for index in inside), last_accuracy],
        distance_m=sum(itertools.starmap(distance, pairwise(path))),
        activity=route["activity"],
    )
    # A gap in the whole trip leaves the part as unsure of its stops as the trip, however little of the gap it keeps.
    if any(
        after - before >= _SPARSE_GAP_S and before < end and after > start
        for (before, _), (after, _) in pairwise(points)
    ):
        part["sparse"] = True
    if "archived" in route:
        part["archived"] = route["archived"]
    return part


def _edge(points: list[tuple[float, Position]], accuracy: list[int], time: float) -> tuple[Position, int]:
    index = bisect_left(points, time - 1, key=itemgetter(0))
    if index < len(points) and abs(points[index][0] - time) < 1:
        return points[index][1], accuracy[index]
    return _position(points, time), max(accuracy[max(0, index - 1) : index + 1])


def _overlap(trip: Route, drive: Route) -> float:
    return max(0.0, min(trip["end"], drive["end"]) - max(trip["start"], drive["start"]))


def _named(part: Route, trip: Route) -> str | None:
    fixes = [Fix(time=time, position=position, accuracy=0) for time, position in _timed(part)]
    steps = [distance(before.position, after.position) for before, after in pairwise(fixes)]
    changes = [(trip["start"] + moment, state) for moment, state in trip.get("reported", [])] or (
        [(trip["start"], trip["activity"])] if trip["activity"] else []
    )
    return activity(fixes, steps, changes, part["start"], part["end"])


def _carried(drive: Route, entities: set[str]) -> Route:
    carried = drive.copy()
    carried["riders"] = sorted(entities)
    return carried


__all__ = [
    "Route",
    "Samples",
    "Visit",
    "Zone",
    "day",
    "link",
    "zone_name",
]
