"""Trips and stays from ordered GPS fixes and activity changes."""

from __future__ import annotations

__lazy_modules__ = ["bisect", "itertools", "math", "operator", "typing"]

import itertools
from bisect import bisect_right
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass
from math import asin, cos, radians, sin, sqrt
from operator import itemgetter
from typing import Final

MAX_GAP_S: Final[int] = 12 * 3600
Position = tuple[float, float]
Changes = Sequence[tuple[float, str]]


@dataclass(frozen=True, slots=True, kw_only=True)
class Settings:
    radius_m: float
    minimum_s: float
    activity_minimum_s: Mapping[str, float]
    accuracy_m: float
    speed_kmh: float


def timeline(fixes: Sequence[Fix], activities: Changes, settings: Settings) -> Iterator[Stay | Trip]:
    points = _filter(fixes, settings)
    first = 0
    for index, (before, after) in enumerate(itertools.pairwise(points), start=1):
        if after.time - before.time >= MAX_GAP_S:
            yield from _continuous(points[first:index], activities, settings)
            first = index
    if points:
        yield from _continuous(points[first:], activities, settings)


def _filter(fixes: Sequence[Fix], settings: Settings) -> list[Fix]:
    valid = [
        fix
        for fix in fixes
        if fix.position != (0, 0) and (not settings.accuracy_m or fix.accuracy <= settings.accuracy_m)
    ]
    spike_window = 3
    if not settings.speed_kmh or len(valid) < spike_window:
        return valid
    result = [valid[0]]
    speed = settings.speed_kmh / 3.6
    for current, following in itertools.pairwise(itertools.islice(valid, 1, None)):
        previous = result[-1]
        if distance(previous.position, current.position) > speed * (current.time - previous.time) and distance(
            previous.position, following.position
        ) <= speed * (following.time - previous.time):
            continue
        result.append(current)
    result.append(valid[-1])
    return result


def distance(left: Position, right: Position) -> float:
    lon, lat = left
    other_lon, other_lat = right
    chord = (
        sin(radians(other_lat - lat) / 2) ** 2
        + cos(radians(lat)) * cos(radians(other_lat)) * sin(radians(other_lon - lon) / 2) ** 2
    )
    return 12_742_000 * asin(min(1, sqrt(chord)))


def _continuous(points: list[Fix], activities: Changes, settings: Settings) -> Iterator[Stay | Trip]:
    departure = points[0].time
    cursor = 0
    for stop in _merge(_stays(points, activities, settings), settings.radius_m):
        yield from _trips(points[cursor : stop.first + 1], activities, departure, stop.stay.start)
        yield stop.stay
        cursor = stop.last
        departure = stop.stay.end
    yield from _trips(points[cursor:], activities, departure, points[-1].time)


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


def interpolate(center: Position, point: Position, fraction: float) -> Position:
    lon, lat = center
    lon += ((point[0] - lon + 180) % 360 - 180) * fraction
    return ((lon + 180) % 360 - 180), lat + (point[1] - lat) * fraction


@dataclass(frozen=True, slots=True, kw_only=True)
class _Stop:
    first: int
    last: int
    stay: Stay


@dataclass(frozen=True, slots=True, kw_only=True)
class Stay:
    start: float
    end: float
    center: Position


def _stays(points: list[Fix], activities: Changes, settings: Settings) -> Iterator[_Stop]:
    departure = float("-inf")
    shortest = min((settings.minimum_s, *settings.activity_minimum_s.values()))
    first = 0
    while first + 1 < len(points):
        # Even a sparse arrival estimate cannot reach back past the preceding fix.
        if points[-1].time - points[max(0, first - 1)].time < shortest:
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
        if end - arrival >= _minimum(points, stop, activities, settings):
            yield stop
            departure = end
            first = last + 1
        elif _short_pause(points, stop, activities, settings.radius_m, shortest):
            first = last + 1
        else:
            first += 1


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


def _speed(outside: Fix, inside: Fix, activities: Changes) -> float:
    return 13.9 if "Driving" in {_at(activities, outside.time), _at(activities, inside.time)} else 1.4


def _at(changes: Changes, time: float) -> str | None:
    index = bisect_right(changes, time, key=itemgetter(0))
    return changes[index - 1][1] if index else None


def _minimum(points: list[Fix], stop: _Stop, activities: Changes, settings: Settings) -> float:
    if stop.last + 1 == len(points) or not settings.activity_minimum_s:
        return settings.minimum_s
    for index in range(stop.first - 1, -1, -1):
        before = points[index]
        if distance(before.position, stop.stay.center) > settings.radius_m:
            if (activity := _at(activities, before.time)) and activity in settings.activity_minimum_s:
                after = points[stop.last + 1].time
                # A phone may report the resumed activity several minutes late.
                start = bisect_right(activities, after, key=itemgetter(0))
                end = bisect_right(activities, after + 300, key=itemgetter(0))
                if _at(activities, after) == activity or any(name == activity for _, name in activities[start:end]):
                    return settings.activity_minimum_s[activity]
            break
    return settings.minimum_s


def _short_pause(points: list[Fix], stop: _Stop, activities: Changes, radius: float, shortest: float) -> bool:
    # Skip a dense pause only if no later start can extend the cluster or meet the minimum.
    if stop.last + 1 == len(points):
        return True
    outside = points[stop.last + 1]
    anchor = points[stop.first]
    last = points[stop.last]
    gap = distance(anchor.position, outside.position)
    if gap <= 3 * radius:
        return False
    latest = outside.time - (gap - radius) / _speed(outside, last, activities)
    return max(latest, last.time) - anchor.time < shortest and all(
        distance(anchor.position, points[idx].position) <= radius / 2 for idx in range(stop.first + 1, stop.last + 1)
    )


def _trips(points: list[Fix], activities: Changes, start: float, end: float) -> Iterator[Trip]:
    if len(points) <= 1:
        return
    points = _split_at_changes(points, activities, start, end)
    first = 0
    activity = _at(activities, start)
    length = 0.0
    for index in range(1, len(points)):
        point = points[index]
        length += distance(points[index - 1].position, point.position)
        if (following := _at(activities, point.time)) != activity or index == len(points) - 1:
            finish = end if index == len(points) - 1 else point.time
            path = tuple(points[first : index + 1])
            speed = length * 3.6 / (finish - start) if finish > start else 0
            walking_limit, driving_minimum = 15, 6
            if activities and speed > walking_limit and activity != "Bike":
                activity = "Driving"
            elif speed < driving_minimum and activity == "Driving":
                activity = None
            yield Trip(start=start, end=finish, path=path, distance_m=length, activity=activity)
            first, start, activity, length = index, finish, following, 0.0


def _split_at_changes(points: list[Fix], activities: Changes, start: float, end: float) -> list[Fix]:
    index = bisect_right(activities, start, key=itemgetter(0))
    if index == len(activities) or activities[index][0] >= end:
        return points
    result = [points[0]]
    for before, after in itertools.pairwise(points):
        left = max(before.time, start)
        right = min(after.time, end)
        while index < len(activities) and activities[index][0] < right:
            change = activities[index][0]
            index += 1
            if change > left:
                position = interpolate(before.position, after.position, (change - left) / (right - left))
                result.append(Fix(time=change, position=position, accuracy=max(before.accuracy, after.accuracy)))
        result.append(after)
    return result


@dataclass(frozen=True, slots=True, kw_only=True)
class Fix:
    time: float
    position: Position
    accuracy: float


@dataclass(frozen=True, slots=True, kw_only=True)
class Trip:
    start: float
    end: float
    path: tuple[Fix, ...]
    distance_m: float
    activity: str | None


__all__ = [
    "MAX_GAP_S",
    "Changes",
    "Fix",
    "Position",
    "Settings",
    "Stay",
    "Trip",
    "distance",
    "interpolate",
    "timeline",
]
