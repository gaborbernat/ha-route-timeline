"""Frequently visited places, computed in memory from the days Route Timeline already serves."""

from __future__ import annotations

import asyncio
from datetime import date, timedelta
from typing import TYPE_CHECKING, TypedDict

from homeassistant.core import callback
from homeassistant.util import dt as dt_util

from .engine.places import Place, Stop, places

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

    from .history import Days, Snapshot


class Frequent:
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, days: Days, radius: float) -> None:
        self.hass = hass
        self.entry = entry
        self.days = days
        self.radius = radius
        # Each day's stops stay in memory until its history changes, so a request reads only days it has not seen.
        self.stops: dict[date, list[Stop]] = {}
        self.revisions: dict[date, int] = {}
        self.epoch = 0
        self.filling: asyncio.Task[None] | None = None

    @callback
    def changed(self, selected: str) -> None:
        if selected == "*":
            self.stops.clear()
            self.epoch += 1
            return
        when = date.fromisoformat(selected)
        self.stops.pop(when, None)
        self.revisions[when] = self.revisions.get(when, 0) + 1

    async def read(self) -> Answer:
        if (earliest := await self.days.earliest()) is None:
            return Answer(places=[], complete=True)
        today = dt_util.now().date()
        window = {day for offset in range(90) if (day := today - timedelta(days=offset)) >= earliest}
        self.stops = {day: stops for day, stops in self.stops.items() if day in window}
        self.revisions = {day: revision for day, revision in self.revisions.items() if day in window}
        if missing := sorted(window - self.stops.keys()):
            if self.filling is None or self.filling.done():
                # Unloading the entry cancels a fill still running.
                self.filling = self.entry.async_create_background_task(
                    self.hass, self._fill(missing), "route_timeline places"
                )
            # Changed days come back in moments, and a first tap gets a few seconds of the months-long first read, which
            # then finishes in the background. Waiting this way, an unload canceling the fill still gets an answer.
            await asyncio.wait({self.filling}, timeout=5)
        stops = [stop for day in sorted(self.stops) for stop in self.stops[day]]
        found = await self.hass.async_add_executor_job(places, stops, self.radius, self.days.zones())
        return Answer(places=found, complete=window <= self.stops.keys())

    async def _fill(self, missing: list[date]) -> None:
        for first in range(0, len(missing), 7):
            batch = missing[first : first + 7]
            epoch = self.epoch
            revisions = {day: self.revisions.get(day, 0) for day in batch}
            snapshots = await self.days.read(batch, keep=False)
            # A day that changed during the read is read again on the next request.
            if self.epoch != epoch:
                return
            self.stops.update({
                day: _stops(snapshot)
                for day, snapshot in snapshots.items()
                if self.revisions.get(day, 0) == revisions[day]
            })


class Answer(TypedDict):
    places: list[Place]
    # False while older days are still being read; the card asks again instead of keeping a partial answer.
    complete: bool


def _stops(snapshot: Snapshot) -> list[Stop]:
    # A stop inside a zone is already named, so it never needs saving as one.
    return [
        Stop(entity=entity, start=segment["start"], end=segment["end"], center=segment["center"], name=segment["place"])
        for entity, segments in snapshot.items()
        for segment in segments
        if "path" not in segment and segment["zone"] is None
    ]


__all__ = [
    "Answer",
    "Frequent",
]
