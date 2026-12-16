"""Trips and stays from ordered GPS fixes and activity changes."""

from __future__ import annotations

__lazy_modules__ = ["bisect", "itertools", "math", "operator", "typing"]

import itertools
from bisect import bisect_left, bisect_right
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from math import asin, cos, radians, sin, sqrt
from operator import itemgetter
from types import MappingProxyType
from typing import Final

MAX_GAP_S: Final[int] = 12 * 3600
# Activity states from Home Assistant's iOS and Android companion apps and common template sensors, case-folded, mapped
# to one name per mode. States that mean "not moving" name no mode, and any other state passes through unchanged.
_MODES: Final[Mapping[str, str | None]] = MappingProxyType({
    "driving": "Driving",
    "automotive": "Driving",
    "in_vehicle": "Driving",
    "walking": "Walking",
    "on_foot": "Walking",
    "running": "Running",
    "cycling": "Bike",
    "on_bicycle": "Bike",
    "bike": "Bike",
    "still": None,
    "stationary": None,
    "tilting": None,
    "unknown": None,
})
Position = tuple[float, float]
Changes = Sequence[tuple[float, str]]

# Bump whenever a change alters the stops or trips computed from the same positions, so archived days computed by the
# previous engine are marked as such.
ENGINE_VERSION: Final[int] = 4


@dataclass(frozen=True, slots=True, kw_only=True)
class Settings:
    radius_m: float
    minimum_s: float
    activity_minimum_s: Mapping[str, float]
    accuracy_m: float
    speed_kmh: float
    default_activity: str | None = None

    @property
    def driving(self) -> bool:
        # A tracker whose trips default to driving is a car that people can ride in.
        return mode(self.default_activity or "") == "Driving"


def mode(activity: str) -> str | None:
    return _MODES.get(activity.strip().casefold(), activity.strip())


def timeline(fixes: Sequence[Fix], activities: Changes, settings: Settings) -> Iterator[Stay | Trip]:
    valid = [
        fix
        for fix in fixes
        if fix.position != (0, 0) and (not settings.accuracy_m or fix.accuracy <= settings.accuracy_m)
    ]
    for track in _tracks(valid, activities, settings.radius_m):
        # Removing a spike can also open a gap between previously connected fixes.
        for points in _tracks(_filter(track, settings), activities, settings.radius_m):
            yield from _collapse(_continuous(points, activities, settings), settings)


def _tracks(points: list[Fix], activities: Changes, radius: float) -> Iterator[list[Fix]]:
    first = 0
    for index, (before, after) in enumerate(itertools.pairwise(points), start=1):
        if after.time - before.time >= MAX_GAP_S and not _quiet(before, after, activities, radius):
            yield points[first:index]
            first = index
    if points:
        yield points[first:] if first else points


def _quiet(before: Fix, after: Fix, activities: Changes, radius: float) -> bool:
    # A tracker that went silent and reappeared where it was, without reporting a moving mode, never left.
    if distance(before.position, after.position) > radius:
        return False
    index = bisect_right(activities, before.time, key=itemgetter(0))
    changes = itertools.takewhile(lambda change: change[0] < after.time, activities[index:])
    return all(mode(state) is None for _, state in changes)


def distance(left: Position, right: Position) -> float:
    lon, lat = left
    other_lon, other_lat = right
    chord = (
        sin(radians(other_lat - lat) / 2) ** 2
        + cos(radians(lat)) * cos(radians(other_lat)) * sin(radians(other_lon - lon) / 2) ** 2
    )
    return 12_742_000 * asin(min(1, sqrt(chord)))


def _filter(valid: list[Fix], settings: Settings) -> list[Fix]:
    spike_window = 3
    if not settings.speed_kmh or len(valid) < spike_window:
        return valid
    result = [valid[0]]
    speed = settings.speed_kmh / 3.6
    for current, following in itertools.pairwise(itertools.islice(valid, 1, None)):
        previous = result[-1]
        # A fix after a long silence cannot vouch that the one before it was a spike.
        if (
            following.time - current.time < MAX_GAP_S
            and distance(previous.position, current.position) > speed * (current.time - previous.time)
            and distance(previous.position, following.position) <= speed * (following.time - previous.time)
        ):
            continue
        result.append(current)
    result.append(valid[-1])
    return result


def _collapse(segments: Iterator[Stay | Trip], settings: Settings) -> list[Stay | Trip]:
    # GPS jitter can split one stop into two with a short hop between them. Join them once; joining a joined stop again
    # would let a chain of short hops swallow a real outing.
    result: list[tuple[Stay | Trip, bool]] = []
    for segment in segments:
        match result[-2:]:
            case [(Stay() as first, False), (Trip() as hop, _)] if isinstance(segment, Stay) and (
                center := _joined(first, hop, segment, settings)
            ):
                result[-2:] = [(Stay(start=first.start, end=segment.end, center=center), True)]
            case _:
                result.append((segment, False))
    return [segment for segment, _ in result]


@dataclass(frozen=True, slots=True, kw_only=True)
class Stay:
    start: float
    end: float
    center: Position


@dataclass(frozen=True, slots=True, kw_only=True)
class Trip:
    start: float
    end: float
    path: tuple[Fix, ...]
    distance_m: float
    activity: str | None


def _joined(first: Stay, hop: Trip, last: Stay, settings: Settings) -> Position | None:
    radius = settings.radius_m
    # A hop held long enough to count as its activity, such as a short bike ride, is a real trip.
    if (minimum := _minimum(settings, hop.activity or "")) is not None and hop.end - hop.start >= minimum:
        return None
    held = (first.end - first.start) + (last.end - last.start)
    center = interpolate(first.center, last.center, (last.end - last.start) / held if held else 0.5)
    # Nobody travels between two real places in under a minute, so such a hop is a position jump. One stray fix
    # between two halves of a stop is noise too; a hop of several fixes went somewhere, since the stop detection would
    # have kept fixes that stayed close.
    jump_s, stray = 60, 3
    if hop.end - hop.start < jump_s:
        return center if distance(first.center, last.center) <= 3 * radius else None
    if hop.end - hop.start >= settings.minimum_s or distance(first.center, last.center) > radius:
        return None
    return center if len(hop.path) <= stray else None


def _minimum(settings: Settings, activity: str) -> float | None:
    # The settings and the sensor may spell an activity in different cases.
    key = _key(activity)
    return next((limit for name, limit in settings.activity_minimum_s.items() if _key(name) == key), None)


def _key(activity: str) -> str:
    return (mode(activity) or activity.strip()).casefold()


def interpolate(center: Position, point: Position, fraction: float) -> Position:
    lon, lat = center
    lon += ((point[0] - lon + 180) % 360 - 180) * fraction
    return ((lon + 180) % 360 - 180), lat + (point[1] - lat) * fraction


def _continuous(points: list[Fix], activities: Changes, settings: Settings) -> Iterator[Stay | Trip]:
    # A tracker that reports no activity, such as a car, can name its trips up front, whatever their speed.
    default = mode(settings.default_activity) if settings.default_activity and not activities else None
    departure = points[0].time
    cursor = 0
    for stop in _merge(_stays(points, activities, settings), settings.radius_m):
        yield from _trips(points[cursor : stop.first + 1], activities, departure, stop.stay.start, default)
        yield stop.stay
        cursor = stop.last
        departure = stop.stay.end
    # A track that never left its first fix's radius and was too short for a stay is neither a stay nor a trip.
    if cursor or any(distance(points[0].position, point.position) > settings.radius_m for point in points):
        yield from _trips(points[cursor:], activities, departure, points[-1].time, default)


def _merge(stops: Iterator[_Stop], radius: float) -> Iterator[_Stop]:
    pending = None
    for stop in stops:
        if pending is None:
            pending = stop
        elif pending.last + 1 == stop.first and distance(pending.stay.center, stop.stay.center) <= radius * 2:
            fraction = (stop.last - stop.first + 1) / (stop.last - pending.first + 1)
            center = interpolate(pending.stay.center, stop.stay.center, fraction)
            pending = _Stop(
                first=pending.first,
                last=stop.last,
                stay=Stay(start=pending.stay.start, end=stop.stay.end, center=center),
            )
        else:
            yield pending
            pending = stop
    if pending:
        yield pending


@dataclass(frozen=True, slots=True, kw_only=True)
class _Stop:
    first: int
    last: int
    stay: Stay


def _stays(points: list[Fix], activities: Changes, settings: Settings) -> Iterator[_Stop]:
    departure = float("-inf")
    rules = _StayRules(points, activities, settings)
    first = 0
    while first + 1 < len(points):
        # Even a sparse arrival estimate cannot reach back past the preceding fix.
        if points[-1].time - points[max(0, first - 1)].time < rules.shortest:
            break
        last, center = _cluster(points, first, settings.radius_m)
        if first == last:
            first += 1
            continue
        arrival = points[first].time
        end = points[last].time
        if first:
            outside = points[first - 1]
            # Reserve travel time after an estimated departure from the previous stay.
            arrival = min(arrival, max(departure, outside.time) + _travel(outside, points[first], center, activities))
        if last + 1 < len(points):
            outside = points[last + 1]
            end = max(end, outside.time - _travel(outside, points[last], center, activities))
        stop = _Stop(first=first, last=last, stay=Stay(start=arrival, end=end, center=center))
        if end - arrival >= rules.minimum(first, last, center):
            yield stop
            departure = end
            first = last + 1
        else:
            first = rules.next_start(stop)


class _StayRules:
    def __init__(self, points: list[Fix], activities: Changes, settings: Settings) -> None:
        self.points = points
        self.activities = activities
        self.settings = settings
        observed = {_key(activity) for _, activity in activities}
        minima = [duration for activity, duration in settings.activity_minimum_s.items() if _key(activity) in observed]
        self.shortest = min((settings.minimum_s, *minima))
        self.travel: list[float] = []
        if minima:
            steps = (distance(before.position, after.position) for before, after in itertools.pairwise(points))
            self.travel = list(itertools.accumulate(steps, initial=0.0))

    def next_start(self, stop: _Stop) -> int:
        radius = self.settings.radius_m
        points = self.points
        spread = max(distance(points[index].position, stop.stay.center) for index in range(stop.first, stop.last + 1))
        if spread > radius / 2 and not _continuous_cluster(
            points[stop.first : stop.last + 1], stop.stay.center, radius
        ):
            return stop.first + 1
        candidate = stop.last + 1
        if candidate == len(points):
            return candidate
        outside = points[candidate]
        last = points[stop.last]
        # Every suffix accepts all its fixes. Accumulate centers backwards to avoid rescanning them.
        center = last.position
        speed = _speed(outside, last, self.activities)
        for index in range(stop.last, stop.first, -1):
            center = interpolate(center, points[index].position, 1 / (stop.last - index + 1))
            gap = distance(center, outside.position)
            # The next fix can extend the stay, or the one after it can recover a single missed fix.
            if gap <= radius or (
                gap <= radius * 2
                and stop.last + 2 < len(points)
                and distance(center, points[stop.last + 2].position) <= radius
            ):
                candidate = index
                continue
            duration = max(last.time, outside.time - gap / speed) - points[index - 1].time
            if duration < self.shortest:
                continue
            # A shifted center can leave earlier fixes outside the stay and change the activity before it.
            first = stop.first if distance(center, stop.stay.center) + spread <= radius else index
            if duration >= self.minimum(first, stop.last, center):
                candidate = index
        return candidate

    def minimum(self, first: int, last: int, center: Position) -> float:
        if last + 1 == len(self.points) or not self.travel:
            return self.settings.minimum_s
        index = first - 1
        while index >= 0:
            before = self.points[index]
            margin = self.settings.radius_m - distance(before.position, center)
            if margin < 0:
                if (activity := _at(self.activities, before.time)) and (
                    limit := _minimum(self.settings, activity)
                ) is not None:
                    after = self.points[last + 1].time
                    # A phone may report the resumed activity several minutes late.
                    start = bisect_right(self.activities, after, key=itemgetter(0))
                    end = bisect_right(self.activities, after + 300, key=itemgetter(0))
                    if _at(self.activities, after) == activity or any(
                        name == activity for _, name in self.activities[start:end]
                    ):
                        return limit
                break
            # Earlier fixes within this much travel cannot be outside the stay.
            index = bisect_left(self.travel, self.travel[index] - margin, hi=index) - 1
        return self.settings.minimum_s


def _continuous_cluster(fixes: list[Fix], center: Position, radius: float) -> bool:
    # Project onto a plane with the widest longitude scale in the cluster to bound spherical distances from above.
    lon, lat = center
    scale = radians(1) * 6_371_000
    # Keep longitudes on one side of the globe even near a pole.
    width = max(radius, scale * cos(radians(max(0, abs(lat) - radius / scale))))
    offsets = [
        complex(((east - lon + 180) % 360 - 180) * width, (north - lat) * scale)
        for east, north in (fix.position for fix in fixes)
    ]
    spread = max(map(abs, offsets))
    if spread > radius:
        return False
    # Split any run before a fix into whole windows and a short tail. A tail of n fixes has mean distance
    # at most (n + 1) * step / 2. Each whole window must have a mean close enough to every fix.
    window = int(2 * radius / max(abs(after - before) for before, after in itertools.pairwise(offsets)))
    total = sum(offsets[:window], 0j)
    for index in range(window, len(offsets) + 1):
        if abs(total) / window + spread > radius:
            return False
        if index < len(offsets):
            total += offsets[index] - offsets[index - window]
    return True


def _speed(outside: Fix, inside: Fix, activities: Changes) -> float:
    return 13.9 if _driving(_at(activities, outside.time)) or _driving(_at(activities, inside.time)) else 1.4


def _driving(activity: str | None) -> bool:
    return activity is not None and mode(activity) == "Driving"


def _at(changes: Changes, time: float) -> str | None:
    index = bisect_right(changes, time, key=itemgetter(0))
    return changes[index - 1][1] if index else None


def _cluster(points: list[Fix], first: int, radius: float) -> tuple[int, Position]:
    center = points[first].position
    last = first
    count = 1
    for index in range(first + 1, len(points)):
        point = points[index].position
        if (gap := distance(center, point)) <= radius:
            count += 1
            center = interpolate(center, point, 1 / count)
            last = index
        elif gap > radius * 2 or index > last + 1:
            break
    return last, center


def _travel(outside: Fix, inside: Fix, center: Position, activities: Changes) -> float:
    return distance(outside.position, center) / _speed(outside, inside, activities)


def _trips(points: list[Fix], activities: Changes, start: float, end: float, default: str | None) -> Iterator[Trip]:
    if len(points) <= 1:
        return
    steps = [distance(before.position, after.position) for before, after in itertools.pairwise(points)]
    yield Trip(
        start=start,
        end=end,
        path=tuple(points),
        distance_m=sum(steps),
        activity=default or activity(points, steps, activities, start, end),
    )


def activity(points: list[Fix], steps: list[float], activities: Changes, start: float, end: float) -> str | None:
    # One trip runs from stop to stop, so the mode held longest names it. Time without a mode, such as a walk to the car
    # reported as still, counts too, and leaves the speed to name the trip.
    held: dict[str | None, float] = {}
    index = bisect_right(activities, start, key=itemgetter(0))
    current, since = (activities[index - 1][1] if index else None), start
    changes = itertools.takewhile(lambda change: change[0] < end, activities[index:])
    for time, state in itertools.chain(changes, [(end, None)]):
        named = None if current is None else mode(current)
        held[named] = held.get(named, 0) + time - since
        current, since = state, time
    dominant = max(held, key=held.__getitem__)
    speed = sum(steps) * 3.6 / (end - start) if end > start else 0
    walking_pace, driving_minimum, driving_pace = 7, 6, 15
    if dominant == "Driving" and speed < driving_minimum:
        return "Walking" if held.get("Walking") else None
    if dominant == "Walking":
        return "Driving" if speed > driving_pace or _sustained(points, steps) else "Walking"
    if dominant is None:
        if speed > driving_pace or _sustained(points, steps):
            return "Driving"
        return "Walking" if speed <= walking_pace else None
    return dominant


def _sustained(points: list[Fix], steps: list[float]) -> bool:
    # A minute faster than any walk, which a traffic jam cannot dilute the way it dilutes the mean. The stretch must
    # hold three fixes, so one long step across a gap in the data does not count.
    window_s, fixes, driving_kmh = 60, 3, 25
    travelled = list(itertools.accumulate(steps, initial=0.0))
    first = 0
    for last, fix in enumerate(points):
        while fix.time - points[first + 1].time >= window_s and last - first >= fixes:
            first += 1
        span = fix.time - points[first].time
        if (
            span >= window_s
            and last - first + 1 >= fixes
            and (travelled[last] - travelled[first]) * 3.6 / span > driving_kmh
        ):
            return True
    return False


@dataclass(frozen=True, slots=True, kw_only=True)
class Fix:
    time: float
    position: Position
    accuracy: float


__all__ = [
    "MAX_GAP_S",
    "Changes",
    "Fix",
    "Position",
    "Settings",
    "Stay",
    "Trip",
    "activity",
    "distance",
    "interpolate",
    "mode",
    "timeline",
]
