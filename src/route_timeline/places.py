"""Frequently visited places from stops across many days."""

from __future__ import annotations

__lazy_modules__ = [
    "collections",
    "itertools",
    f"{__spec__.parent}.timeline",  # ty: ignore[missing-union-attribute]  # Imported packages have a spec.
]

from collections import Counter
from dataclasses import dataclass
from itertools import combinations
from typing import TYPE_CHECKING, TypedDict

from .timeline import Position, distance, interpolate

if TYPE_CHECKING:
    from collections.abc import Iterable, Sequence

    from .day import Zone


def places(stops: Iterable[Stop], radius: float, zones: Sequence[Zone]) -> list[Place]:
    # Leader clustering: few hundred stops a season make a smarter algorithm, or a dependency for one, not worth it.
    # Sorting first makes the result independent of the order the days arrive in.
    clusters: list[_Cluster] = []
    for stop in sorted(stops, key=lambda stop: (stop.start, stop.entity, stop.center)):
        index = min(range(len(clusters)), key=lambda at: distance(clusters[at].center, stop.center), default=None)
        if index is None or not _close(clusters[index].center, stop.center, radius):
            clusters.append(_Cluster(center=stop.center, stops=(stop,)))
        else:
            clusters[index] = clusters[index].join(_Cluster(center=stop.center, stops=(stop,)))
    # A cluster's center drifts as it grows, so two that started apart can end up closer than a stop's reach.
    while pair := next(
        (
            (first, second)
            for first, second in combinations(range(len(clusters)), 2)
            if _close(clusters[first].center, clusters[second].center, radius)
        ),
        None,
    ):
        first, second = pair
        clusters[first] = clusters[first].join(clusters.pop(second))
    found = [cluster.place(radius) for cluster in clusters]
    # A place overlapping a zone would take some of that zone's stays if saved as a zone of its own.
    return sorted(
        (
            place
            for place in found
            if place["visits"] > 1
            and all(distance(zone.center, place["center"]) >= zone.radius + place["radius"] for zone in zones)
        ),
        key=lambda place: (-place["visits"], place["center"]),
    )


def _close(left: Position, right: Position, radius: float) -> bool:
    return distance(left, right) <= radius


@dataclass(frozen=True, slots=True, kw_only=True)
class _Cluster:
    center: Position
    stops: tuple[Stop, ...]

    def join(self, other: _Cluster) -> _Cluster:
        weight = len(other.stops) / (len(self.stops) + len(other.stops))
        return _Cluster(center=interpolate(self.center, other.center, weight), stops=(*self.stops, *other.stops))

    def place(self, radius: float) -> Place:
        names = Counter(stop.name for stop in self.stops if stop.name)
        return Place(
            center=self.center,
            radius=max(radius, *(distance(self.center, stop.center) for stop in self.stops)),
            name=min(names, key=lambda name: (-names[name], name)) if names else None,
            visits=_outings(self.stops),
            trackers=sorted({stop.entity for stop in self.stops}),
        )


class Place(TypedDict):
    center: Position
    radius: float
    name: str | None
    visits: int
    trackers: list[str]


def _outings(stops: Iterable[Stop]) -> int:
    # Stops that overlap in time are one outing: people who arrived together, or a stay split at midnight.
    count = 0
    end = float("-inf")
    for stop in sorted(stops, key=lambda stop: stop.start):
        if stop.start > end:
            count += 1
        end = max(end, stop.end)
    return count


@dataclass(frozen=True, slots=True, kw_only=True)
class Stop:
    entity: str
    start: float
    end: float
    center: Position
    name: str | None


__all__ = [
    "Place",
    "Stop",
    "places",
]
