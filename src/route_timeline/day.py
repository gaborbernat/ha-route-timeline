"""Local calendar days cut from a continuous track."""

from __future__ import annotations

__lazy_modules__ = [
    "bisect",
    "itertools",
    "operator",
    f"{__spec__.parent}.timeline",  # ty: ignore[missing-union-attribute]  # Imported packages have a spec.
]

import re
from bisect import bisect_right
from dataclasses import dataclass
from itertools import pairwise
from operator import itemgetter
from typing import TYPE_CHECKING, Final, NotRequired, TypedDict

from .timeline import Changes, Fix, Position, Settings, Stay, Trip, distance, interpolate, timeline

if TYPE_CHECKING:
    from collections.abc import Sequence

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
    activities = [change for change in samples.activities if change[1] not in _OFFLINE]
    return _clip(list(timeline(samples.fixes, activities, settings)), samples.places, zones, start, end)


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
                    center=(round(segment.center[0], 5), round(segment.center[1], 5)),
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


def _route(trip: Trip, start: float, end: float) -> Route:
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
    return _flagged(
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


def _flagged(route: Route, trip: Trip) -> Route:
    # A sparse tracker can drop whole stops inside a long silence, which the card warns about.
    start, end = route["start"], route["end"]
    sparse_gap_s = 900
    if any(min(after.time, end) - max(before.time, start) >= sparse_gap_s for before, after in pairwise(trip.path)):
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


__all__ = [
    "Route",
    "Samples",
    "Visit",
    "Zone",
    "day",
]
