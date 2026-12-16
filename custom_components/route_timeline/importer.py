"""Positions, activities and places read from Google Timeline exports and GPX files."""

from __future__ import annotations

import codecs
import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from functools import partial
from types import MappingProxyType
from typing import TYPE_CHECKING, BinaryIO, Final, NamedTuple

import gpxpy
import ijson
from gpxpy.gpx import GPX, GPXException, GPXTrackPoint

from .engine.day import Samples
from .engine.timeline import Fix

if TYPE_CHECKING:
    from collections.abc import Callable, Iterable, Iterator
    from pathlib import Path

    JSON = dict[str, "JSON"] | list["JSON"] | str | int | float | bool | None


def read(path: Path, oldest: float) -> Imported:
    # Positions from before oldest are older than the archive keeps, so they are left out before they count.
    if path.suffix.casefold() == ".gpx":
        return _gpx(path, oldest)
    collected = _Collected(oldest)
    try:
        collected.read(path)
    except ijson.JSONError as error:
        raise ValueError(path.name) from error
    return collected.imported()


def _gpx(path: Path, oldest: float) -> Imported:
    # gpxpy reads the whole file and holds about twenty times its size, so a larger file is refused before reading it.
    # That bound also keeps a GPX file far below the position cap a JSON file needs, since JSON is read as a stream.
    if path.stat().st_size > GPX_LIMIT_MB * 1_000_000:
        raise TooLargeError(GPX_LIMIT_MB)
    try:
        parsed = gpxpy.parse(path.read_text(encoding="utf-8"))
    except GPXException as error:
        raise ValueError(path.name) from error
    points = list(_points(parsed))
    # GPX times are UTC; a time without an offset still means UTC.
    timed = [
        Fix(
            time=(point.time if point.time.tzinfo else point.time.replace(tzinfo=UTC)).timestamp(),
            position=(point.longitude, point.latitude),
            accuracy=0,
        )
        for point in points
        if point.time is not None
    ]
    if not timed:
        raise ValueError(path.name)
    return Imported(
        samples=Samples(
            fixes=sorted((fix for fix in timed if fix.time >= oldest), key=_time), activities=[], places=[]
        ),
        skipped=len(points) - len(timed),
        others=0,
    )


class TooLargeError(Exception):
    pass


def _points(parsed: GPX) -> Iterator[GPXTrackPoint]:
    for track in parsed.tracks:
        for segment in track.segments:
            yield from segment.points


class Imported(NamedTuple):
    samples: Samples
    # Entries that could not be read, or that came after the position limit.
    skipped: int
    # Records.json positions from devices other than the one with the most positions.
    others: int


def _time(fix: Fix) -> float:
    return fix.time


class _Collected:
    def __init__(self, oldest: float) -> None:
        self.oldest = oldest
        self.fixes: list[Fix] = []
        self.activities: list[tuple[float, str]] = []
        self.places: list[tuple[float, str]] = []
        self.skipped = 0
        self.others = 0
        # A million positions take about 270 MB, which a 2 GB board can hold next to Home Assistant.
        self.room = 1_000_000
        self.read_any = False

    def imported(self) -> Imported:
        if not self.read_any:
            msg = "no positions"
            raise ValueError(msg)
        samples = Samples(
            fixes=sorted(self.fixes, key=_time), activities=sorted(self.activities), places=sorted(self.places)
        )
        return Imported(samples=samples, skipped=self.skipped, others=self.others)

    def read(self, path: Path) -> None:
        # Google writes the section that names the format first, so finding it reads only the start of the file.
        with _open(path) as stream:
            shape = next(
                (
                    "item" if event == "start_array" else value
                    for prefix, event, value in ijson.parse(stream)
                    if not prefix and (event == "start_array" or (event == "map_key" and value in _SECTIONS))
                ),
                None,
            )
        # Each section is streamed, so memory stays flat whatever the file size.
        match shape:
            case "item":
                self.each(_items(path, "item"), self.segment)
            case "semanticSegments":
                self.each(_items(path, "semanticSegments.item"), self.segment)
                self.each(_items(path, "rawSignals.item"), self.signal)
            case "timelineObjects":
                self.each(_items(path, "timelineObjects.item"), self.timeline_object)
            case "locations":
                self.records(path)
            case _:
                raise ValueError(path.name)

    def each(self, items: Iterable[JSON], handle: Callable[[dict[str, JSON]], bool]) -> None:
        # A broken entry is skipped and counted; the import fails only when nothing at all could be read.
        for item in items:
            try:
                read = isinstance(item, dict) and handle(item)
            except (ValueError, OverflowError, OSError):
                read = False
            self.skipped += not read

    def segment(self, segment: dict[str, JSON]) -> bool:
        # Android exports latLng objects and timed path points; iOS exports geo: strings and minute offsets.
        start, end = _when(segment.get("startTime")), _when(segment.get("endTime"))
        if start is None or end is None:
            return False
        if isinstance(visit := segment.get("visit"), dict):
            candidate = _object(visit.get("topCandidate"))
            position = _point(candidate.get("placeLocation"))
            return position is not None and self.visit(start, end, position, _semantic(candidate.get("semanticType")))
        if isinstance(activity := segment.get("activity"), dict):
            begin, finish = (_point(activity.get(key)) for key in ("start", "end"))
            path = [(start, begin), (end, finish)] if begin and finish else []
            return self.trip(start, end, path, _object(activity.get("topCandidate")).get("type"))
        # A timelineMemory segment carries no positions, so an empty path is not an error.
        path = segment.get("timelinePath")
        self.each(path if isinstance(path, list) else [], partial(self.path_point, start))
        return True

    def visit(self, start: datetime, end: datetime, position: tuple[float, float], name: str | None) -> bool:
        # A visit carries no positions of its own; regular fixes at its center let stop detection see it. A visit
        # longer than the longest range the card shows is cut there, so one bad entry cannot flood the import.
        end = min(end, start + _LONGEST_VISIT)
        steps = max(1, int((end - start) / _VISIT_STEP))
        fixes = [
            Fix(time=(start + (end - start) * step / steps).timestamp(), position=position, accuracy=0)
            for step in range(steps + 1)
        ]
        if not self.add(fixes):
            return False
        if name:
            self.places.extend(((start.timestamp(), name), (end.timestamp(), "")))
        return True

    def add(self, fixes: list[Fix]) -> bool:
        self.read_any = True
        fixes = [fix for fix in fixes if fix.time >= self.oldest]
        if len(fixes) > self.room:
            return False
        self.room -= len(fixes)
        self.fixes.extend(fixes)
        return True

    def trip(
        self, start: datetime, end: datetime, path: list[tuple[datetime, tuple[float, float]]], kind: JSON
    ) -> bool:
        if not self.add([Fix(time=when.timestamp(), position=position, accuracy=0) for when, position in path]):
            return False
        if isinstance(kind, str) and (activity := _activity(kind)):
            # The engine keeps an activity through an empty state, so mark the end the way phones do.
            self.activities.extend(((start.timestamp(), activity), (end.timestamp(), "Still")))
        return True

    def path_point(self, start: datetime, point: dict[str, JSON]) -> bool:
        time = _when(point.get("time"))
        if time is None and (offset := point.get("durationMinutesOffsetFromStartTime")) is not None:
            time = start + timedelta(minutes=float(str(offset)))
        position = _lat_lng(point.get("point"))
        return (
            time is not None
            and position is not None
            and self.add([Fix(time=time.timestamp(), position=position, accuracy=0)])
        )

    def signal(self, signal: dict[str, JSON]) -> bool:
        # Raw signals also hold Wi-Fi scans and activity records, which carry no position and are not errors.
        if "position" not in signal:
            return True
        position = _object(signal["position"])
        time, where = _when(position.get("timestamp")), _lat_lng(position.get("LatLng"))
        accuracy = _number(position.get("accuracyMeters"))
        return (
            time is not None
            and where is not None
            and self.add([Fix(time=time.timestamp(), position=where, accuracy=accuracy)])
        )

    def timeline_object(self, item: dict[str, JSON]) -> bool:
        if isinstance(visit := item.get("placeVisit"), dict):
            location = _object(visit.get("location"))
            start, end = _duration(visit)
            position = _e7(location, "latitudeE7", "longitudeE7")
            if start is None or end is None or position is None:
                return False
            name = location.get("name") or _semantic(location.get("semanticType"))
            return self.visit(start, end, position, str(name) if name else None)
        if isinstance(segment := item.get("activitySegment"), dict):
            return self.activity_segment(segment)
        return False

    def activity_segment(self, segment: dict[str, JSON]) -> bool:
        start, end = _duration(segment)
        if start is None or end is None:
            return False
        timed = [
            (when, position)
            for point in _listed(_object(segment.get("simplifiedRawPath")).get("points"))
            if (when := _when(point.get("timestamp") or point.get("timestampMs")))
            and (position := _e7(point, "latE7", "lngE7"))
        ]
        waypoints = [
            _e7(_object(segment.get("startLocation")), "latitudeE7", "longitudeE7"),
            *(_e7(point, "latE7", "lngE7") for point in _listed(_object(segment.get("waypointPath")).get("waypoints"))),
            _e7(_object(segment.get("endLocation")), "latitudeE7", "longitudeE7"),
        ]
        return self.trip(start, end, timed or _spread(start, end, waypoints), segment.get("activityType"))

    def records(self, path: Path) -> None:
        # Records.json mixes every signed-in device; interleaving a phone and a tablet would zigzag, so keep the device
        # with the most positions. The first pass only counts devices.
        devices = Counter(item.get("deviceTag") for item in _items(path, "locations.item") if isinstance(item, dict))
        if not devices:
            return
        device, kept = devices.most_common(1)[0]
        self.others += devices.total() - kept
        self.each(
            (
                item
                for item in _items(path, "locations.item")
                if not isinstance(item, dict) or item.get("deviceTag") == device
            ),
            self.record,
        )

    def record(self, location: dict[str, JSON]) -> bool:
        time = _when(location.get("timestamp") or location.get("timestampMs"))
        position = _e7(location, "latitudeE7", "longitudeE7")
        accuracy = _number(location.get("accuracy"))
        return (
            time is not None
            and position is not None
            and self.add([Fix(time=time.timestamp(), position=position, accuracy=accuracy)])
        )


def _open(path: Path) -> BinaryIO:
    # Windows editors save JSON with a byte order mark, which the parser rejects.
    stream = path.open("rb")
    if stream.read(len(codecs.BOM_UTF8)) != codecs.BOM_UTF8:
        stream.seek(0)
    return stream


def _items(path: Path, prefix: str) -> Iterator[JSON]:
    with _open(path) as stream:
        yield from ijson.items(stream, prefix, use_float=True)


def _when(value: JSON) -> datetime | None:
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if isinstance(value, int):
        return datetime.fromtimestamp(value / 1000, UTC)
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else None


def _object(value: JSON) -> dict[str, JSON]:
    return value if isinstance(value, dict) else {}


def _point(value: JSON) -> tuple[float, float] | None:
    return _lat_lng(value.get("latLng") if isinstance(value, dict) else value)


def _semantic(value: JSON) -> str | None:
    # Android writes INFERRED_HOME, iOS writes Inferred Home.
    return _SEMANTIC.get(value.upper().replace(" ", "_")) if isinstance(value, str) else None


def _activity(kind: str) -> str | None:
    key = kind.upper().replace(" ", "_")
    if key == "UNKNOWN_ACTIVITY_TYPE":
        return None
    return _ACTIVITIES.get(key, kind.replace("_", " ").capitalize())


def _lat_lng(value: JSON) -> tuple[float, float] | None:
    if not isinstance(value, str) or not (match := _COORDINATES.search(value)):
        return None
    return _valid(float(match["lat"]), float(match["lon"]))


def _valid(lat: float, lon: float) -> tuple[float, float] | None:
    latitude_limit, longitude_limit = 90, 180
    return (lon, lat) if abs(lat) <= latitude_limit and abs(lon) <= longitude_limit else None


def _number(value: JSON) -> float:
    return float(value) if isinstance(value, int | float) else 0


def _duration(item: dict[str, JSON]) -> tuple[datetime | None, datetime | None]:
    duration = _object(item.get("duration"))
    return (
        _when(duration.get("startTimestamp") or duration.get("startTimestampMs")),
        _when(duration.get("endTimestamp") or duration.get("endTimestampMs")),
    )


def _e7(item: dict[str, JSON], lat_key: str, lon_key: str) -> tuple[float, float] | None:
    lat, lon = item.get(lat_key), item.get(lon_key)
    if not isinstance(lat, int) or not isinstance(lon, int):
        return None
    return _valid(lat / 1e7, lon / 1e7)


def _listed(value: JSON) -> Iterator[dict[str, JSON]]:
    if isinstance(value, list):
        yield from (item for item in value if isinstance(item, dict))


def _spread(
    start: datetime, end: datetime, positions: list[tuple[float, float] | None]
) -> list[tuple[datetime, tuple[float, float]]]:
    # Waypoints carry no times, so space them evenly across the trip.
    known = [position for position in positions if position]
    # A path needs at least a start and an end.
    if not known[1:]:
        return []
    return [(start + (end - start) * index / (len(known) - 1), position) for index, position in enumerate(known)]


_COORDINATES: Final[re.Pattern[str]] = re.compile(
    r"""
    (?P<lat>-?\d+(?:\.\d+)?)  # latitude in degrees
    °?,\s*                    # Android adds a degree sign, iOS writes geo:lat,lon
    (?P<lon>-?\d+(?:\.\d+)?)  # longitude in degrees
    """,
    re.VERBOSE,
)
GPX_LIMIT_MB: Final[int] = 10
_VISIT_STEP: Final[timedelta] = timedelta(minutes=5)
_LONGEST_VISIT: Final[timedelta] = timedelta(days=31)
_SECTIONS: Final[frozenset[str]] = frozenset({"semanticSegments", "timelineObjects", "locations"})
_SEMANTIC: Final[MappingProxyType[str, str]] = MappingProxyType({
    "HOME": "Home",
    "INFERRED_HOME": "Home",
    "WORK": "Work",
    "INFERRED_WORK": "Work",
})
# Google's activity types, mapped to the labels the companion apps use so trips read the same.
_ACTIVITIES: Final[MappingProxyType[str, str]] = MappingProxyType({
    "IN_PASSENGER_VEHICLE": "Driving",
    "IN_VEHICLE": "Driving",
    "IN_CAR": "Driving",
    "DRIVING": "Driving",
    "IN_TAXI": "Driving",
    "MOTORCYCLING": "Driving",
    "WALKING": "Walking",
    "ON_FOOT": "Walking",
    "RUNNING": "Running",
    "CYCLING": "Cycling",
    "ON_BICYCLE": "Cycling",
    "IN_BUS": "Bus",
    "IN_TRAIN": "Train",
    "IN_SUBWAY": "Train",
    "IN_TRAM": "Train",
    "FLYING": "Flying",
    "IN_FERRY": "Boat",
    "SAILING": "Boat",
})

__all__ = [
    "GPX_LIMIT_MB",
    "Imported",
    "TooLargeError",
    "read",
]
