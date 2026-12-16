"""Assist tools that answer where a track was and how far it travelled."""

from __future__ import annotations

from abc import abstractmethod
from collections import Counter
from datetime import timedelta
from typing import TYPE_CHECKING, cast, override

import probatio as vol
from homeassistant.components.homeassistant.exposed_entities import async_should_expose
from homeassistant.components.llm import LLMTools
from homeassistant.core import callback
from homeassistant.helpers.llm import LLM_API_ASSIST, Tool, ToolAnnotations, ToolResult
from homeassistant.util import dt as dt_util

from .live import DAY, MOMENT, Stay, Trip, is_route, loaded, parts

if TYPE_CHECKING:
    from datetime import date, datetime

    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.llm import LLMContext, ToolInput
    from homeassistant.util.json import JsonObjectType

    from .history import Days


# Home Assistant loads the platform's tools by name.
@callback
def async_get_tools(  # simplint: ignore[unexported-public-name, unused-definition]  # Loaded by name.
    hass: HomeAssistant, llm_context: LLMContext, api_id: str
) -> LLMTools | None:
    if api_id != LLM_API_ASSIST or (days := loaded(hass)) is None:
        return None
    # Assist only sees entities exposed to it, so a track's history follows its tracker's exposure.
    names = {
        entity: _text(state.name if (state := hass.states.get(entity)) else entity) or entity
        for entity in days.tracks
        if async_should_expose(hass, llm_context.assistant, entity)
    }
    if not names:
        return None
    repeated = Counter(names.values())
    tracks = {(f"{name} ({entity})" if repeated[name] > 1 else name): entity for entity, name in names.items()}
    return LLMTools(tools=[_LocationAt(days, tracks), _Summary(days, tracks)])


def _text(text: str | None) -> str | None:
    # Zone and place names reach the conversation agent, so keep them to one short line.
    if text is None:
        return None
    return " ".join("".join(char if char.isprintable() else " " for char in text).split())[:64]


class _TrackTool(Tool):
    integration = "route_timeline"
    annotations = ToolAnnotations(read_only=True, destructive=False, idempotent=True, open_world=False)

    def __init__(self, days: Days, tracks: dict[str, str]) -> None:
        self.days = days
        self.tracks = tracks

    @override
    async def async_call(self, hass: HomeAssistant, tool_input: ToolInput, llm_context: LLMContext) -> ToolResult:
        args = self.parameters(tool_input.tool_args)
        # The timeline is administrator data in the card, and stays so here.
        user = (
            await hass.auth.async_get_user(llm_context.context.user_id)
            if llm_context.context and llm_context.context.user_id
            else None
        )
        if user is None or not user.is_admin:
            return _error("Only administrators can read Route Timeline history.")
        return await self.answer(self.tracks[args["track"]], args)

    @abstractmethod
    async def answer(self, entity: str, args: dict[str, date | datetime | str]) -> ToolResult: ...


def _error(message: str) -> ToolResult:
    return ToolResult(data={"error": message}, error=True)


class _LocationAt(_TrackTool):
    name = "route_timeline__location_at"
    description = (
        "Tells where a person or tracker was at a past time: the zone or place of a stay, or the activity of a trip."
    )

    def __init__(self, days: Days, tracks: dict[str, str]) -> None:
        super().__init__(days, tracks)
        self.parameters = vol.Schema({
            vol.Required("track", description="Name of the person or tracker"): vol.In(sorted(tracks)),
            vol.Required("time", description="Local date and time"): MOMENT,
        })

    @override
    async def answer(self, entity: str, args: dict[str, date | datetime | str]) -> ToolResult:
        when = cast("datetime", args["time"])
        moment = dt_util.as_local(when.replace(tzinfo=when.tzinfo or dt_util.get_default_time_zone()))
        if moment > dt_util.now():
            return _error("That time is in the future.")
        # A stay or trip that crossed midnight began the day before.
        snapshot = await self.days.read([moment.date() - timedelta(days=1), moment.date()], [entity])
        found = next(
            (
                part
                for part in parts([item for items in snapshot.values() for item in items[entity]])
                if part.start <= moment < part.end
            ),
            None,
        )
        if found is None:
            return ToolResult(data={"status": "unknown"})
        span = {"start": _local(found.start), "end": _local(found.end)}
        if isinstance(found, Trip):
            return ToolResult(data={"status": "moving", "activity": _text(found.activity), **span})
        return ToolResult(data={"status": "staying", "zone": _text(found.zone), "place": _text(found.place), **span})


def _local(moment: datetime) -> str:
    return dt_util.as_local(moment).isoformat(timespec="seconds")


class _Summary(_TrackTool):
    name = "route_timeline__summary"
    description = (
        "Summarizes how far a person or tracker travelled and where it stayed over one or more past days, at most 31."
    )

    def __init__(self, days: Days, tracks: dict[str, str]) -> None:
        super().__init__(days, tracks)
        self.parameters = vol.Schema({
            vol.Required("track", description="Name of the person or tracker"): vol.In(sorted(tracks)),
            vol.Required("start", description="First local date"): DAY,
            vol.Optional("end", description="Last local date; defaults to the first"): DAY,
        })

    @override
    async def answer(self, entity: str, args: dict[str, date | datetime | str]) -> ToolResult:
        start = cast("date", args["start"])
        end = cast("date", args.get("end", start))
        longest = 31
        if not 0 <= (end - start).days < longest:
            return _error(f"The range must cover 1 to {longest} days.")
        snapshot = await self.days.read(
            [start + timedelta(days=offset) for offset in range((end - start).days + 1)], [entity]
        )
        routes = {selected: [item for item in items[entity] if is_route(item)] for selected, items in snapshot.items()}
        distance = {selected: sum(route["distance_m"] for route in found) / 1000 for selected, found in routes.items()}
        driving = {
            selected: sum(route["end"] - route["start"] for route in found if route["activity"] == "Driving") / 60
            for selected, found in routes.items()
        }
        # Per-place totals keep a month-long answer small, where a list of every stay would not be.
        places: dict[str | None, list[float]] = {}
        for part in parts([item for items in snapshot.values() for item in items[entity]]):
            if isinstance(part, Stay):
                totals = places.setdefault(_text(part.zone or part.place), [0, 0])
                totals[0] += 1
                totals[1] += (part.end - part.start).total_seconds() / 60
        data: JsonObjectType = {
            "distance_km": round(sum(distance.values()), 1),
            "driving_minutes": round(sum(driving.values())),
            "days": [
                {
                    "date": selected.isoformat(),
                    "distance_km": round(distance[selected], 1),
                    "driving_minutes": round(driving[selected]),
                }
                for selected in routes
                if distance[selected]
            ],
            "places": [
                {"name": name, "visits": round(visits), "minutes": round(minutes)}
                for name, (visits, minutes) in sorted(places.items(), key=lambda pair: -pair[1][1])[:10]
            ],
        }
        return ToolResult(data=data)


__all__ = []
