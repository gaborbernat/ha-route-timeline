"""Local calendar days cut from a continuous track."""

from __future__ import annotations

__lazy_modules__ = [
    "bisect",
    "itertools",
    "operator",
    f"{__spec__.parent}.timeline",  # ty: ignore[missing-union-attribute]  # Imported packages have a spec.
]

from bisect import bisect_right
from dataclasses import dataclass
from itertools import pairwise
from operator import itemgetter
from typing import TYPE_CHECKING, Final, TypedDict

from .timeline import Changes, Fix, Position, Settings, Stay, Trip, distance, interpolate, timeline

if TYPE_CHECKING:
    from collections.abc import Sequence

# A sensor that is offline reports nothing. Unknown is a real activity reading, since Android reports it when it cannot
# tell the activity, but it names no place.
_OFFLINE: Final[frozenset[str]] = frozenset({"", "unavailable"})
_UNKNOWN: Final[frozenset[str]] = _OFFLINE | {"unknown"}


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
    return days(samples, settings, zones, [(start, end)])[0]


def days(
    samples: Samples, settings: Settings, zones: Sequence[Zone], windows: Sequence[tuple[float, float]]
) -> list[list[Visit | Route]]:
    # An offline activity sensor keeps the last known activity rather than splitting the trip.
    activities = [change for change in samples.activities if change[1] not in _OFFLINE]
    segments = list(timeline(samples.fixes, activities, settings))
    return [_clip(segments, samples.places, zones, start, end) for start, end in windows]


def _clip(
    segments: Sequence[Stay | Trip], places: Changes, zones: Sequence[Zone], start: float, end: float
) -> list[Visit | Route]:
    result: list[Visit | Route] = []
    for segment in segments:
        left = max(start, segment.start)
        right = min(end, segment.end)
        if left >= right:
            continue
        if isinstance(segment, Stay):
            matches = [(distance(segment.center, zone.center), zone) for zone in zones]
            nearest = min((pair for pair in matches if pair[0] <= pair[1].radius), key=itemgetter(0), default=None)
            result.append(
                Visit(
                    start=left,
                    end=right,
                    center=segment.center,
                    zone=nearest[1].name if nearest else None,
                    place=_place(places, segment),
                )
            )
        else:
            result.append(_route(segment, left, right))
    return result


class Visit(TypedDict):
    start: float
    end: float
    center: Position
    zone: str | None
    place: str | None


def _place(places: Changes, stay: Stay) -> str | None:
    index = bisect_right(places, stay.start, key=itemgetter(0))
    duration: dict[str, float] = {}
    for offset in range(max(0, index - 1), len(places)):
        time, name = places[offset]
        if time >= stay.end:
            break
        until = places[offset + 1][0] if offset + 1 < len(places) else stay.end
        if name.casefold() not in _UNKNOWN:
            duration[name] = duration.get(name, 0) + min(until, stay.end) - max(time, stay.start)
    return max(duration, key=duration.__getitem__, default=None)


def _route(trip: Trip, start: float, end: float) -> Route:
    if start == trip.start and end == trip.end:
        return Route(
            start=start,
            end=end,
            path=[p.position for p in trip.path],
            distance_m=trip.distance_m,
            activity=trip.activity,
        )
    path: list[Position] = []
    length = 0.0
    for before, after in pairwise(trip.path):
        left = max(trip.start, before.time)
        right = min(trip.end, after.time)
        if right <= start or left >= end:
            continue
        low = (max(start, left) - left) / (right - left)
        high = (min(end, right) - left) / (right - left)
        if not path:
            path.append(interpolate(before.position, after.position, low))
        path.append(interpolate(before.position, after.position, high))
        length += distance(before.position, after.position) * (high - low)
    return Route(start=start, end=end, path=path, distance_m=length, activity=trip.activity)


class Route(TypedDict):
    start: float
    end: float
    path: list[Position]
    distance_m: float
    activity: str | None


__all__ = [
    "Route",
    "Samples",
    "Visit",
    "Zone",
    "day",
    "days",
]
