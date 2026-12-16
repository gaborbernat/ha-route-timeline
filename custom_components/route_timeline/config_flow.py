"""Stop detection settings, and one subentry per track."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Final

import probatio as vol
from homeassistant.config_entries import (
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryData,
    ConfigSubentryFlow,
    SubentryFlowResult,
)
from homeassistant.helpers.selector import (
    EntitySelector,
    EntitySelectorConfig,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    ObjectSelector,
    Selector,
    TextSelector,
)

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry

Input = Mapping[str, float | list[dict[str, str | float]]]
Track = Mapping[str, str]
TRACK: Final[str] = "track"


# Home Assistant registers the subclass when it imports the flow.
class _RouteTimelineFlow(ConfigFlow, domain="route_timeline"):  # simplint: ignore[unused-definition]
    VERSION = 2

    @classmethod
    def async_get_supported_subentry_types(cls, config_entry: ConfigEntry) -> dict[str, type[ConfigSubentryFlow]]:  # ruff: ignore[unused-class-method-parameter]  # Overrides keep the base parameter name.
        return {TRACK: _TrackFlow}

    async def async_step_user(self, user_input: Input | None = None) -> ConfigFlowResult:
        self._async_abort_entries_match()
        errors = {}
        if user_input is not None:
            tracks = user_input["tracks"]
            if not isinstance(tracks, list) or not tracks:
                errors["base"] = "missing_track"
            elif len({row["entity"] for row in tracks}) != len(tracks):
                errors["base"] = "duplicate_track"
            elif (error := _invalid(user_input)) is not None:
                errors["base"] = error
            else:
                settings = {key: value for key, value in user_input.items() if key != "tracks"}
                return self.async_create_entry(
                    title="Route Timeline",
                    data=settings,
                    subentries=[subentry({key: str(value) for key, value in row.items()}) for row in tracks],
                )
        schema = vol.Schema({
            vol.Required("tracks"): ObjectSelector({
                "multiple": True,
                "label_field": "entity",
                "translation_key": "tracks",
                "fields": {
                    "entity": {"required": True, "selector": _TRACKERS},
                    "activity": {"selector": _SENSOR},
                    "places": {"selector": _SENSOR},
                },
            }),
            **_settings(),
        })
        return self.async_show_form(
            step_id="user", data_schema=self.add_suggested_values_to_schema(schema, user_input or {}), errors=errors
        )

    async def async_step_reconfigure(self, user_input: Input | None = None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry()
        errors = {}
        if user_input is not None:
            if (error := _invalid(user_input)) is None:
                return self.async_update_and_abort(entry, data=dict(user_input))
            errors["base"] = error
        return self.async_show_form(
            step_id="reconfigure",
            data_schema=self.add_suggested_values_to_schema(vol.Schema(_settings()), user_input or entry.data),
            errors=errors,
        )


class _TrackFlow(ConfigSubentryFlow):
    async def async_step_user(self, user_input: Track | None = None) -> SubentryFlowResult:
        entry = self._get_entry()
        errors = {}
        if user_input is not None:
            if any(track.unique_id == user_input["entity"] for track in entry.subentries.values()):
                errors["base"] = "duplicate_track"
            else:
                return self.async_create_entry(
                    title=user_input["entity"], data=dict(user_input), unique_id=user_input["entity"]
                )
        return self._form("user", vol.Required("entity"), user_input or {}, errors)

    def _form(
        self, step: str, entity: vol.Marker | None, values: Mapping[str, str], errors: dict[str, str]
    ) -> SubentryFlowResult:
        schema = vol.Schema({
            **({entity: _TRACKERS} if entity else {}),
            vol.Optional("activity"): _SENSOR,
            vol.Optional("places"): _SENSOR,
        })
        return self.async_show_form(
            step_id=step, data_schema=self.add_suggested_values_to_schema(schema, values), errors=errors
        )

    async def async_step_reconfigure(self, user_input: Track | None = None) -> SubentryFlowResult:
        track = self._get_reconfigure_subentry()
        if user_input is not None:
            return self.async_update_and_abort(self._get_entry(), track, data={**user_input, "entity": track.unique_id})
        # The entity names the track and its entities, so changing it means adding a new track.
        return self._form("reconfigure", None, track.data, {})


def _invalid(settings: Input) -> str | None:
    return None if isinstance(settings.get("activity_minutes", []), list) else "invalid_activity"


def subentry(track: Track) -> ConfigSubentryData:
    return ConfigSubentryData(data=dict(track), subentry_type=TRACK, title=track["entity"], unique_id=track["entity"])


def _settings() -> dict[vol.Marker, Selector]:
    return {
        vol.Required("radius_m", default=75): _number(10, "m"),
        vol.Required("minimum_minutes", default=10): _number(1, "min"),
        vol.Optional("activity_minutes"): ObjectSelector({
            "multiple": True,
            "label_field": "name",
            "translation_key": "activity_minutes",
            "fields": {
                "name": {"required": True, "selector": TextSelector()},
                "minutes": {"required": True, "selector": _number(1, "min")},
            },
        }),
        vol.Required("accuracy_m", default=100): _number(0, "m"),
        vol.Required("speed_kmh", default=300): _number(0, "km/h"),
    }


def _number(minimum: int, unit: str) -> Selector[NumberSelectorConfig]:
    return NumberSelector({"min": minimum, "mode": NumberSelectorMode.BOX, "unit_of_measurement": unit})


_TRACKERS: Final[Selector[EntitySelectorConfig]] = EntitySelector({"domain": ["person", "device_tracker"]})
_SENSOR: Final[Selector[EntitySelectorConfig]] = EntitySelector({"domain": "sensor"})

__all__ = [
    "TRACK",
    "Track",
    "subentry",
]
