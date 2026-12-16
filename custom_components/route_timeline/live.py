"""Today's totals, the current stay and the last trip of each exposed track."""

from __future__ import annotations

import logging
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from typing import TYPE_CHECKING, Final, TypeIs

import probatio as vol
from homeassistant.components.recorder import get_instance
from homeassistant.core import callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.selector import DateSelector, DateTimeSelector
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator
from homeassistant.util import dt as dt_util

from .history import CHANGED

if TYPE_CHECKING:
    import asyncio
    from collections.abc import Sequence

    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import Event, EventStateChangedData, HomeAssistant

    from .engine.day import Route, Visit
    from .frequent import Frequent
    from .history import Days


@dataclass(frozen=True, kw_only=True, slots=True)
class Runtime:
    days: Days
    today: Today
    exposed: list[ConfigSubentry]
    frequent: Frequent


@dataclass(frozen=True, kw_only=True, slots=True)
class Summary:
    day: date
    distance_km: float
    driving_min: float
    stay: Stay | None
    trip: Trip | None


class Today(DataUpdateCoordinator[dict[str, Summary]]):
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, days: Days, tracks: list[str]) -> None:
        # Stays only appear after the minimum stop, so poll as well as follow reports. A moving tracker reports every
        # few seconds, so its reports wait for the cooldown and share one read.
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name="Route Timeline",
            update_interval=_POLL,
            request_refresh_debouncer=Debouncer(hass, _LOGGER, cooldown=60, immediate=False),
        )
        self.entry = entry
        self.days = days
        self.tracks = tracks
        self.histories: dict[tuple[str, date], asyncio.Task[list[Route]]] = {}
        if tracks:
            sources = [*tracks, *(sensor for track in tracks for sensor in days.tracks[track].values())]
            entry.async_on_unload(async_track_state_change_event(hass, sources, self._moved))
            entry.async_on_unload(async_dispatcher_connect(hass, CHANGED, self._changed))

    @callback
    def _moved(self, _event: Event[EventStateChangedData]) -> None:
        self.hass.async_create_task(self.async_request_refresh(), eager_start=True)

    @callback
    def _changed(self, selected: str) -> None:
        # A zone edit or a purge changes every track; a single report is followed through its own tracker.
        if selected == "*":
            self.hass.async_create_task(self.async_request_refresh(), eager_start=True)

    async def _async_update_data(self) -> dict[str, Summary]:
        today = dt_util.now().date()
        day = today - timedelta(days=1)
        snapshot = await self.days.read([day, today], self.tracks)
        items = {entity: [*snapshot[day][entity], *snapshot[today][entity]] for entity in self.tracks}
        # A stay that fills whole days began earlier; the recorder bounds how far back it can be found.
        earliest = today - timedelta(days=get_instance(self.hass).keep_days)
        unfinished = [entity for entity in self.tracks if _whole_day(snapshot[day][entity], day)]
        while unfinished and day > earliest:
            day -= timedelta(days=1)
            earlier = (await self.days.read([day], unfinished))[day]
            for entity in unfinished:
                items[entity] = [*earlier[entity], *items[entity]]
            unfinished = [entity for entity in unfinished if _whole_day(earlier[entity], day)]
        return {entity: _summary(today, snapshot[today][entity], items[entity]) for entity in self.tracks}

    def routes(self, entity: str, first: date) -> asyncio.Task[list[Route]]:
        # The distance and driving time sensors rebuild the same days, so they share one read.
        if (key := (entity, first)) not in self.histories:
            self.histories[key] = self.entry.async_create_background_task(
                self.hass, self._routes(entity, first), f"route_timeline history {entity}"
            )
        return self.histories[key]

    async def _routes(self, entity: str, first: date) -> list[Route]:
        selected = [first + timedelta(days=offset) for offset in range((dt_util.now().date() - first).days + 1)]
        routes: list[Route] = []
        for chunk in range(0, len(selected), 31):
            snapshot = await self.days.read(selected[chunk : chunk + 31], [entity])
            routes.extend(item for items in snapshot.values() for item in items[entity] if is_route(item))
        return routes


def _whole_day(items: Sequence[Visit | Route], day: date) -> bool:
    # Only a single stay spanning the whole day began earlier than the day; a day with any trip already holds the
    # start of its last stay.
    return (
        len(items) == 1 and not is_route(items[0]) and items[0]["start"] <= dt_util.start_of_local_day(day).timestamp()
    )


def _summary(day: date, today: Sequence[Visit | Route], items: Sequence[Visit | Route]) -> Summary:
    # Totals count today only; earlier days show where a stay or trip that crossed midnight began.
    routes = [item for item in today if is_route(item)]
    joined = parts(items)
    last = joined[-1] if joined else None
    return Summary(
        day=day,
        distance_km=sum(route["distance_m"] for route in routes) / 1000,
        driving_min=sum(route["end"] - route["start"] for route in routes if route["activity"] == "Driving") / 60,
        stay=last if isinstance(last, Stay) else None,
        trip=next(
            (
                before
                for before, after in reversed(list(pairwise(joined)))
                if isinstance(before, Trip) and isinstance(after, Stay)
            ),
            None,
        ),
    )


def parts(items: Sequence[Visit | Route]) -> list[Stay | Trip]:
    return _joined([_part(item) for item in items])


def _joined(parts: list[Stay | Trip]) -> list[Stay | Trip]:
    # Days end at midnight, so a stay or trip across it arrives as two parts that share the boundary. Parts that meet
    # at any other time, or trips with different activities, are different trips, such as a walk and the ride it was
    # split from.
    joined: list[Stay | Trip] = []
    for part in parts:
        previous = joined[-1] if joined else None
        midnight = previous is not None and previous.end == part.start == _midnight(part.start)
        if midnight and isinstance(previous, Trip) and isinstance(part, Trip) and previous.activity == part.activity:
            joined[-1] = replace(previous, end=part.end, distance_km=previous.distance_km + part.distance_km)
        elif midnight and isinstance(previous, Stay) and isinstance(part, Stay):
            joined[-1] = replace(previous, end=part.end)
        else:
            joined.append(part)
    return joined


def _midnight(moment: datetime) -> datetime:
    return dt_util.start_of_local_day(dt_util.as_local(moment).date())


def _part(item: Visit | Route) -> Stay | Trip:
    if is_route(item):
        return Trip(
            start=_time(item["start"]),
            end=_time(item["end"]),
            distance_km=item["distance_m"] / 1000,
            activity=item["activity"],
        )
    return Stay(start=_time(item["start"]), end=_time(item["end"]), zone=item["zone"], place=item["place"])


def _time(timestamp: float) -> datetime:
    return datetime.fromtimestamp(timestamp, UTC)


@dataclass(frozen=True, kw_only=True, slots=True)
class Stay:
    start: datetime
    end: datetime
    zone: str | None
    place: str | None


@dataclass(frozen=True, kw_only=True, slots=True)
class Trip:
    start: datetime
    end: datetime
    distance_km: float
    activity: str | None


def is_route(item: Visit | Route) -> TypeIs[Route]:
    return "path" in item


def loaded(hass: HomeAssistant) -> Days | None:
    entries: list[ConfigEntry[Runtime]] = hass.config_entries.async_loaded_entries("route_timeline")
    return entries[0].runtime_data.days if entries else None


# Python dates end at years 1 and 9999, and a day's read reaches one day to each side.
_EARLIEST: Final[date] = date(2, 1, 1)
_LATEST: Final[date] = date(9998, 12, 31)
DAY: Final[vol.All] = vol.All(DateSelector(), cv.date, vol.Range(min=_EARLIEST, max=_LATEST))
MOMENT: Final[vol.All] = vol.All(
    DateTimeSelector(),
    cv.datetime,
    vol.Check(lambda moment: _EARLIEST <= moment.date() <= _LATEST, msg=f"must be between {_EARLIEST} and {_LATEST}"),
)
_LOGGER: Final[logging.Logger] = logging.getLogger(__package__)
_POLL: Final[timedelta] = timedelta(minutes=5)

__all__ = [
    "DAY",
    "MOMENT",
    "Runtime",
    "Stay",
    "Summary",
    "Today",
    "Trip",
    "is_route",
    "loaded",
    "parts",
]
