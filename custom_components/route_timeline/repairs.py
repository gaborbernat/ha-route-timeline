"""Repairs issues for tracks Route Timeline cannot read."""

from __future__ import annotations

import logging
from datetime import date, timedelta
from functools import partial
from typing import TYPE_CHECKING, Final

from homeassistant.components.recorder import get_instance
from homeassistant.core import callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.helpers.start import async_at_started
from homeassistant.util import dt as dt_util

from .vehicle import SENSORS, detect

if TYPE_CHECKING:
    from collections.abc import Callable, Container, Iterable

    from homeassistant.config_entries import ConfigSubentry
    from homeassistant.core import CALLBACK_TYPE, Event, EventStateChangedData, HomeAssistant

    from .history import Days


@callback
def watch_tracks(hass: HomeAssistant, tracks: list[ConfigSubentry]) -> CALLBACK_TYPE:
    debouncer = Debouncer(
        hass, _LOGGER, cooldown=5, immediate=False, function=partial(_check_tracks, hass, tracks), background=True
    )

    @callback
    def registry_changed(_event: Event[er.EventEntityRegistryUpdatedData]) -> None:
        debouncer.async_schedule_call()

    @callback
    def appeared_or_left(event: Event[EventStateChangedData]) -> None:
        # Location updates change the state all day; only an entity coming or going changes an issue.
        if event.data["old_state"] is None or event.data["new_state"] is None:
            debouncer.async_schedule_call()

    # Checking before start would flag every tracker whose integration has not loaded yet.
    @callback
    def started(_hass: HomeAssistant) -> None:
        _check_tracks(hass, tracks)
        stops.append(hass.bus.async_listen(er.EVENT_ENTITY_REGISTRY_UPDATED, registry_changed))
        stops.append(async_track_state_change_event(hass, watched(hass, tracks), appeared_or_left))

    stops: list[CALLBACK_TYPE] = [debouncer.async_shutdown]
    stops.append(async_at_started(hass, started))

    @callback
    def stop() -> None:
        for unsubscribe in stops:
            unsubscribe()

    return stop


@callback
def _check_tracks(hass: HomeAssistant, tracks: list[ConfigSubentry]) -> None:
    recorded = get_instance(hass).entity_filter
    registry = er.async_get(hass)
    wanted: dict[str, tuple[str, dict[str, str]]] = {}
    for track in tracks:
        for key, entity in _entities(hass, track).items():
            if (problem := _problem(hass, registry, entity, recorded)) is not None:
                kind = "entity" if problem == "disabled" else "tracker" if key == "entity" else "sensor"
                placeholders = {"track": track.title, "entity": entity}
                wanted[f"{problem}_{track.subentry_id}_{key}"] = (f"{problem}_{kind}", placeholders)
    for issue_id, (key, placeholders) in wanted.items():
        ir.async_create_issue(
            hass,
            "route_timeline",
            issue_id,
            is_fixable=False,
            severity=ir.IssueSeverity.WARNING,
            translation_key=key,
            translation_placeholders=placeholders,
        )
    for issue_id in _issue_ids(hass, wanted):
        ir.async_delete_issue(hass, "route_timeline", issue_id)


def _entities(hass: HomeAssistant, track: ConfigSubentry) -> dict[str, str]:
    # A Tesla tracker's car sensors are found on its device; the ones a track sets explicitly win, as in the history.
    named = {key: entity for key in ("entity", "activity", "places", *SENSORS) if (entity := track.data.get(key))}
    return detect(hass, track.data["entity"]) | named


def _problem(
    hass: HomeAssistant, registry: er.EntityRegistry, entity: str, recorded: Callable[[str], bool] | None
) -> str | None:
    if (entry := registry.async_get(entity)) is not None and entry.disabled:
        return "disabled"
    if hass.states.get(entity) is None and entry is None:
        return "missing"
    if recorded is not None and not recorded(entity):
        return "excluded"
    return None


def _issue_ids(hass: HomeAssistant, keep: Container[str] = ()) -> list[str]:
    return [
        issue_id
        for (domain, issue_id) in ir.async_get(hass).issues
        if domain == "route_timeline"
        and issue_id.startswith(("missing_", "excluded_", "disabled_"))
        and issue_id not in keep
    ]


def watched(hass: HomeAssistant, tracks: Iterable[ConfigSubentry]) -> list[str]:
    return sorted({entity for track in tracks for entity in _entities(hass, track).values()})


async def check_retention(hass: HomeAssistant, days: Days, selected: list[date]) -> None:
    recorder = get_instance(hass)
    today = dt_util.now().date()
    older = {when for when in selected if (today - when).days >= recorder.keep_days}
    # The card refetches today all day, so the issue keeps the oldest day it was raised for and clears only once the
    # recorder keeps that long; otherwise it would come and go with every refetch.
    issue = ir.async_get(hass).async_get_issue("route_timeline", "short_retention")
    if issue is not None and issue.translation_placeholders:
        older.add(today - timedelta(days=int(issue.translation_placeholders["requested"])))
    # Only a request past the retention, or a raised issue, needs the database read.
    if not older:
        return
    # A day before any history has nothing a longer retention would keep, such as the start of a month grid, and a day
    # the archive kept shows in full whatever the recorder keeps.
    earliest = await days.earliest()
    archived = (await days.archive.get(sorted(older))).keys()
    requested = max(
        ((today - when).days for when in older if earliest is not None and when >= earliest and when not in archived),
        default=0,
    )
    # The recorder keeps keep_days times 24 hours, so the day that many days back has already lost its morning.
    if not recorder.auto_purge or requested < recorder.keep_days:
        ir.async_delete_issue(hass, "route_timeline", "short_retention")
        return
    ir.async_create_issue(
        hass,
        "route_timeline",
        "short_retention",
        is_fixable=False,
        severity=ir.IssueSeverity.WARNING,
        translation_key="short_retention",
        translation_placeholders={"requested": str(requested), "kept": str(recorder.keep_days)},
        learn_more_url="https://www.home-assistant.io/integrations/recorder/#purge_keep_days",
    )


@callback
def clear_issues(hass: HomeAssistant) -> None:
    for issue_id in [*_issue_ids(hass), "short_retention"]:
        ir.async_delete_issue(hass, "route_timeline", issue_id)


_LOGGER: Final[logging.Logger] = logging.getLogger(__name__)

__all__ = [
    "check_retention",
    "clear_issues",
    "watch_tracks",
    "watched",
]
