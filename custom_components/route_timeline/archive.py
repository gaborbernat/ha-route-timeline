"""Finished days kept after the recorder purges them."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from dataclasses import asdict, dataclass, field, replace
from datetime import date, datetime
from hashlib import sha256
from typing import TYPE_CHECKING, Final, Literal, TypedDict

from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import STORAGE_DIR, Store
from lru import LRU

from .engine.timeline import ENGINE_VERSION, Settings

if TYPE_CHECKING:
    from collections.abc import Collection, Mapping

    from homeassistant.core import HomeAssistant

    from .engine.day import Route, Visit

Source = Literal["recorder", "import"]


class Archive:
    def __init__(
        self,
        hass: HomeAssistant,
        years: int,
        budget_mb: int,
        settings: Mapping[str, Settings],
        sensors: Mapping[str, Mapping[str, str]],
    ) -> None:
        self.hass = hass
        # Identifies what computed a tracker's day, so a copy from another engine, other settings or other sensors can
        # be told apart: the activity sensor names trips, and the place and vehicle sensors fill what a day stores.
        # Zones stay out: the reader matches archived stops against the current zones. Unset fields stay out too, so a
        # new optional setting does not mark every archived day stale.
        self.fingerprints = {
            entity: sha256(
                json.dumps(
                    [
                        ENGINE_VERSION,
                        {key: value for key, value in asdict(rules).items() if value is not None},
                        sensors.get(entity, {}),
                    ],
                    sort_keys=True,
                ).encode()
            ).hexdigest()[:16]
            for entity, rules in settings.items()
        }
        self.limit(years, budget_mb)
        # The files on disk are the index, so no crash between two writes can leave a month unaccounted for.
        self.sizes: dict[str, int] = {}
        self.stores: dict[str, Store[_Stored]] = {}
        # A range of up to 31 days touches at most two months, and the nightly run walks months in order.
        self.loaded: LRU[str, _Stored] = LRU(3)
        # Reads, imports, the nightly run and purges share the loaded months, so each runs alone.
        self.lock = asyncio.Lock()
        # The report revision of each day when the nightly run last saved it.
        self.saved: LRU[date, int] = LRU(62)
        # Counts the changes to what the archive returns, so a reader can tell whether a day it combined is current.
        self.revision = 0
        self.runs = Runs()
        self.runs_store: Store[_Run] = Store(hass, 1, _RUNS)

    def limit(self, years: int, budget_mb: int) -> None:
        self.years = years
        self.budget = budget_mb * 1_000_000

    async def load(self) -> None:
        self.sizes = await self.hass.async_add_executor_job(_sizes, self.hass.config.path(STORAGE_DIR))
        if stored := await self.runs_store.async_load():
            purged = stored.get("purged")
            self.runs = Runs(
                last=date.fromisoformat(last) if (last := stored.get("last")) else None,
                purged=datetime.fromisoformat(purged) if purged else None,
                tracks=stored.get("tracks", []),
            )

    async def ran(self, today: date) -> None:
        self.runs = replace(self.runs, last=today)
        await self._save_runs()

    async def _save_runs(self) -> None:
        runs = self.runs
        await self.runs_store.async_save(
            _Run(
                last=runs.last.isoformat() if runs.last else None,
                purged=runs.purged.isoformat() if runs.purged else None,
                tracks=runs.tracks,
            )
        )

    async def purged(self, cutoff: datetime) -> None:
        self.runs = replace(self.runs, purged=cutoff if self.runs.purged is None else max(self.runs.purged, cutoff))
        await self._save_runs()

    async def track(self, tracks: Collection[str]) -> None:
        # A track removed while the entry was not loaded leaves days behind, so the next setup forgets them.
        if removed := set(self.runs.tracks) - set(tracks):
            await self.forget(removed)
        self.runs = replace(self.runs, tracks=sorted(tracks))
        await self._save_runs()

    async def forget(self, entities: Collection[str], until: date | None = None) -> None:
        # Without an end date this forgets every day, as when a track is removed.
        last = until.isoformat() if until else "9999-12-31"
        async with self.lock:
            for key in sorted(key for key in self.sizes if key <= last[:7]):
                stored = await self._month(key)
                changed = False
                for when, kept in list(stored["days"].items()):
                    if when > last or kept.keys().isdisjoint(entities):
                        continue
                    stored["days"][when] = {entity: entry for entity, entry in kept.items() if entity not in entities}
                    if not stored["days"][when]:
                        del stored["days"][when]
                    changed = True
                if changed:
                    await self._save(key, stored)

    async def _month(self, key: str) -> _Stored:
        if (found := self.loaded.get(key)) is not None:
            return found
        stored = None
        if key in self.sizes:
            try:
                # Home Assistant renames a corrupt file and raises a repair issue, then returns nothing.
                stored = await self._store(key).async_load()
            except HomeAssistantError:
                _LOGGER.exception("Could not read archived month %s", key)
            if not stored or not stored["days"]:
                self.sizes.pop(key)
        found = self.loaded[key] = stored or _Stored(days={})
        return found

    def _store(self, key: str) -> Store[_Stored]:
        if key not in self.stores:
            # One file per month keeps a nightly save small however long the archive grows.
            self.stores[key] = Store(self.hass, 1, f"{_PREFIX}{key}", serialize_in_event_loop=False)
        return self.stores[key]

    async def _save(self, key: str, stored: _Stored) -> None:
        if not stored["days"]:
            await self._remove(key)
            return
        store = self._store(key)
        await store.async_save(stored)
        self.revision += 1
        self.sizes[key] = await self.hass.async_add_executor_job(os.path.getsize, store.path)

    async def _remove(self, key: str) -> None:
        await self._store(key).async_remove()
        self.revision += 1
        self.sizes.pop(key, None)
        self.loaded.pop(key, None)

    async def earliest(self) -> date | None:
        # A removed track takes its days along and an emptied month is deleted, but a month that failed to load is
        # empty, so the oldest month with days starts the archive.
        async with self.lock:
            for key in sorted(self.sizes):
                if days := (await self._month(key))["days"]:
                    return date.fromisoformat(min(days))
        return None

    async def get(self, selected: Collection[date]) -> dict[date, dict[str, Archived]]:
        result: dict[date, dict[str, Archived]] = {}
        async with self.lock:
            for when in selected:
                if self.covers(when) and (found := (await self._month(_month(when)))["days"].get(when.isoformat())):
                    result[when] = found
        return result

    def covers(self, when: date) -> bool:
        return _month(when) in self.sizes

    async def put(
        self, days: dict[date, dict[str, list[Visit | Route]]], source: Source, whole: Mapping[date, Collection[str]]
    ) -> set[date]:
        # Whole lists, per day, the trackers the recorder holds the entire day for.
        accepted: set[date] = set()
        async with self.lock:
            for key in sorted({_month(when) for when in days}):
                stored = await self._month(key)
                changed = False
                for when in sorted(when for when in days if _month(when) == key):
                    kept = stored["days"].get(when.isoformat(), {})
                    taken, updated = _merge(kept, days[when], source, self.fingerprints, whole.get(when, ()))
                    if taken:
                        accepted.add(when)
                        stored["days"][when.isoformat()] = kept
                    changed |= updated
                if changed:
                    await self._save(key, stored)
        return accepted

    async def prune(self, today: date) -> None:
        async with self.lock:
            oldest = _month(self.oldest(today))
            expired = [key for key in self.sizes if key < oldest]
            total = sum(size for key, size in self.sizes.items() if key not in expired)
            for key in sorted(key for key in self.sizes if key not in expired):
                if total <= self.budget:
                    break
                expired.append(key)
                total -= self.sizes[key]
            for key in expired:
                await self._remove(key)

    def oldest(self, today: date) -> date:
        return date(today.year - self.years, today.month, 1)


@dataclass(frozen=True, slots=True, kw_only=True)
class Runs:
    last: date | None = None
    # The latest cutoff of a manual recorder purge, from which the archive copy wins.
    purged: datetime | None = None
    # The tracks of the last setup, so days of a track removed while the entry was not loaded can be forgotten.
    tracks: list[str] = field(default_factory=list)


def _sizes(folder: str) -> dict[str, int]:
    with os.scandir(folder) as entries:
        return {match["month"]: entry.stat().st_size for entry in entries if (match := _FILE.fullmatch(entry.name))}


class _Run(TypedDict, total=False):
    last: str | None
    purged: str | None
    tracks: list[str]


class _Stored(TypedDict):
    days: dict[str, dict[str, Archived]]


def _month(when: date) -> str:
    return f"{when.year:04d}-{when.month:02d}"


def _merge(
    kept: dict[str, Archived],
    snapshot: dict[str, list[Visit | Route]],
    source: Source,
    fingerprints: Mapping[str, str],
    whole: Collection[str],
) -> tuple[bool, bool]:
    taken = changed = False
    for entity, rows in snapshot.items():
        existing = kept.get(entity)
        complete = source == "recorder" and entity in whole
        if not rows or not _replaces(existing, source, complete=complete):
            continue
        taken = True
        # Stored rows come back from JSON with lists for tuples; compare in that form.
        entry = Archived(
            rows=json.loads(json.dumps(rows)), source=source, fingerprint=fingerprints[entity], complete=complete
        )
        if existing != entry:
            kept[entity] = entry
            changed = True
    return taken, changed


def _replaces(existing: Archived | None, source: Source, *, complete: bool) -> bool:
    # A part of a day, as on the day Home Assistant was installed, lacks the hours only an import has. So a recorded
    # copy replaces an import only when the recorder held the whole day, and an import replaces only a part day.
    if existing is None or existing["source"] == source:
        return True
    return complete if source == "recorder" else not existing["complete"]


class Archived(TypedDict):
    rows: list[Visit | Route]
    source: Source
    # Which engine version and settings computed the rows.
    fingerprint: str
    # Whether the recorder held the tracker for the whole day; an import never is.
    complete: bool


async def remove_archive(hass: HomeAssistant) -> None:
    for key in await hass.async_add_executor_job(_sizes, hass.config.path(STORAGE_DIR)):
        await Store[_Stored](hass, 1, f"{_PREFIX}{key}").async_remove()
    await Store[_Run](hass, 1, _RUNS).async_remove()


_LOGGER: Final[logging.Logger] = logging.getLogger(__name__)
_PREFIX: Final[str] = "route_timeline.archive."
# The last archive run, so a start after nights Home Assistant was off can catch up, the manual purge cutoff and the
# tracks of the last setup.
_RUNS: Final[str] = "route_timeline.archive_runs"
_FILE: Final[re.Pattern[str]] = re.compile(r"route_timeline\.archive\.(?P<month>\d{4}-\d{2})")
YEARS: Final[int] = 5
BUDGET_MB: Final[int] = 200

__all__ = [
    "BUDGET_MB",
    "YEARS",
    "Archive",
    "Archived",
    "Source",
    "remove_archive",
]
