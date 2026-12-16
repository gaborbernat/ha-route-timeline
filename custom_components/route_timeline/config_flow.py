"""Stop detection settings, and one subentry per track."""

from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Final

import probatio as vol
from homeassistant.components.file_upload import process_uploaded_file
from homeassistant.config_entries import (
    ConfigEntryState,
    ConfigFlow,
    ConfigFlowResult,
    ConfigSubentryData,
    ConfigSubentryFlow,
    OptionsFlow,
    SubentryFlowResult,
)
from homeassistant.core import callback
from homeassistant.data_entry_flow import section
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.selector import (
    BooleanSelector,
    EntitySelector,
    EntitySelectorConfig,
    FileSelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    ObjectSelector,
    Selector,
    SelectSelector,
    SelectSelectorConfig,
    SelectSelectorMode,
    TextSelector,
)
from homeassistant.util import dt as dt_util

from .archive import BUDGET_MB, YEARS
from .history import CHANGED, Days
from .importer import GPX_LIMIT_MB, Imported, TooLargeError, read
from .vehicle import SENSORS

if TYPE_CHECKING:
    from homeassistant.config_entries import ConfigEntry
    from homeassistant.core import HomeAssistant

Input = Mapping[str, float | list[dict[str, str | float]]]
Track = Mapping[str, str]
_Form = Mapping[str, str | float | bool | Mapping[str, str | float]]
TRACK: Final[str] = "track"


# Home Assistant registers the subclass when it imports the flow.
class _RouteTimelineFlow(ConfigFlow, domain="route_timeline"):  # simplint: ignore[unused-definition]
    VERSION = 2

    @classmethod
    def async_get_supported_subentry_types(cls, config_entry: ConfigEntry) -> dict[str, type[ConfigSubentryFlow]]:  # ruff: ignore[unused-class-method-parameter]  # Overrides keep the base parameter name.
        return {TRACK: _TrackFlow}

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:  # ruff: ignore[unused-static-method-parameter]  # HA passes the entry by name.
        return _Options()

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
    async def async_step_user(self, user_input: _Form | None = None) -> SubentryFlowResult:
        entry = self._get_entry()
        errors = {}
        if user_input is not None:
            track = _flat(user_input)
            # The entity selector returns the entity ID as text; only the optional numbers are not.
            entity = str(track["entity"])
            if any(existing.unique_id == entity for existing in entry.subentries.values()):
                errors["base"] = "duplicate_track"
            else:
                return self.async_create_entry(title=entity, data=track, unique_id=entity)
        return self._form("user", vol.Required("entity"), _flat(user_input or {}), errors)

    def _form(
        self, step: str, entity: vol.Marker | None, values: Mapping[str, str | float | bool], errors: dict[str, str]
    ) -> SubentryFlowResult:
        schema = vol.Schema({
            **({entity: _TRACKERS} if entity else {}),
            vol.Optional("activity"): _SENSOR,
            vol.Optional("places"): _SENSOR,
            vol.Required("expose", default=False): BooleanSelector(),
            # Tesla trackers find these on their own device, so the section stays folded for everyone else.
            vol.Optional("vehicle"): section(
                vol.Schema({vol.Optional(key): _CHARGING if key == "charging" else _SENSOR for key in SENSORS}),
                {"collapsed": True},
            ),
            vol.Optional("stops"): section(
                vol.Schema({
                    vol.Optional("radius_m"): _number(10, "m"),
                    vol.Optional("minimum_minutes"): _number(1, "min"),
                    vol.Optional("default_activity"): _ACTIVITY,
                }),
                {"collapsed": True},
            ),
        })
        # A track can override how its own stops are found, for example a tighter radius for a car.
        stops = ("radius_m", "minimum_minutes", "default_activity")
        suggested = {
            **{key: value for key, value in values.items() if key not in {*SENSORS, *stops}},
            "vehicle": {key: values[key] for key in SENSORS if key in values},
            "stops": {key: values[key] for key in stops if key in values},
        }
        return self.async_show_form(
            step_id=step, data_schema=self.add_suggested_values_to_schema(schema, suggested), errors=errors
        )

    async def async_step_reconfigure(self, user_input: _Form | None = None) -> SubentryFlowResult:
        track = self._get_reconfigure_subentry()
        if user_input is not None:
            data = {**_flat(user_input), "entity": track.unique_id}
            return self.async_update_and_abort(self._get_entry(), track, data=data, reason="reconfigure_successful")
        # The entity names the track and its entities, so changing it means adding a new track.
        return self._form("reconfigure", None, track.data, {})


def _flat(user_input: _Form) -> dict[str, str | float | bool]:
    # The form nests optional fields in sections; a track stores them next to the others.
    flat: dict[str, str | float | bool] = {}
    for key, value in user_input.items():
        if isinstance(value, Mapping):
            flat.update(value)
        else:
            flat[key] = value
    return flat


def _number(minimum: int, unit: str) -> Selector[NumberSelectorConfig]:
    return NumberSelector({"min": minimum, "mode": NumberSelectorMode.BOX, "unit_of_measurement": unit})


class _Options(OptionsFlow):
    async def async_step_init(self, _user_input: None = None) -> ConfigFlowResult:
        if self.config_entry.state is not ConfigEntryState.LOADED:
            return self.async_abort(reason="not_loaded")
        return self.async_show_menu(step_id="init", menu_options=["import_history", "archive"])

    async def async_step_import_history(self, user_input: dict[str, str] | None = None) -> ConfigFlowResult:
        days: Days = self.config_entry.runtime_data.days
        errors = {}
        if user_input is not None:
            try:
                oldest = dt_util.start_of_local_day(days.archive.oldest(dt_util.now().date())).timestamp()
                found = await self.hass.async_add_executor_job(_upload, self.hass, user_input["file"], oldest)
            except TooLargeError:
                errors["file"] = "too_large"
                user_input = {"entity": user_input["entity"]}
            except ValueError:
                errors["file"] = "invalid_file"
                # The upload is gone once read, so the form must not offer it again.
                user_input = {"entity": user_input["entity"]}
            else:
                entity = user_input["entity"]
                rows = await self.hass.async_add_executor_job(days.imported, entity, found.samples, days.zones())
                accepted = await days.archive.put({when: {entity: kept} for when, kept in rows.items()}, "import", {})
                # An import can pass the size limit, which drops the oldest months right away rather than counting them.
                await days.archive.prune(dt_util.now().date())
                async_dispatcher_send(self.hass, CHANGED, "*")
                return self.async_abort(
                    reason="imported",
                    description_placeholders={
                        "days": str(sum(map(days.archive.covers, accepted))),
                        "skipped": str(found.skipped),
                        "others": str(found.others),
                    },
                )
        schema = vol.Schema({
            vol.Required("entity"): SelectSelector({"options": list(days.tracks)}),
            vol.Required("file"): FileSelector({"accept": ".json,.gpx"}),
        })
        return self.async_show_form(
            step_id="import_history",
            data_schema=self.add_suggested_values_to_schema(schema, user_input),
            errors=errors,
            description_placeholders={"limit": str(GPX_LIMIT_MB)},
        )

    async def async_step_archive(self, user_input: dict[str, float] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            # Number selectors return floats, and the archive counts whole years and megabytes. Saving reloads the
            # entry with the new limits, so pruning here only makes the change take effect before the reply.
            limits = {key: int(value) for key, value in user_input.items()}
            archive = self.config_entry.runtime_data.days.archive
            archive.limit(limits["archive_years"], limits["archive_mb"])
            await archive.prune(dt_util.now().date())
            return self.async_create_entry(data={**self.config_entry.options, **limits})
        schema = vol.Schema({
            vol.Required("archive_years", default=YEARS): _number(1, "years"),
            vol.Required("archive_mb", default=BUDGET_MB): _number(1, "MB"),
        })
        return self.async_show_form(
            step_id="archive", data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options)
        )


def _upload(hass: HomeAssistant, file_id: str, oldest: float) -> Imported:
    with process_uploaded_file(hass, file_id) as path:
        return read(path, oldest)


def _invalid(settings: Input) -> str | None:
    return None if isinstance(settings.get("activity_minutes", []), list) else "invalid_activity"


def subentry(track: Mapping[str, str]) -> ConfigSubentryData:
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


_TRACKERS: Final[Selector[EntitySelectorConfig]] = EntitySelector({"domain": ["person", "device_tracker"]})
_SENSOR: Final[Selector[EntitySelectorConfig]] = EntitySelector({"domain": "sensor"})
_CHARGING: Final[Selector[EntitySelectorConfig]] = EntitySelector({"domain": ["sensor", "binary_sensor"]})
# A typed value such as Train names trips too.
_ACTIVITY: Final[Selector[SelectSelectorConfig]] = SelectSelector({
    "options": ["driving", "walking", "running", "bike"],
    "custom_value": True,
    "mode": SelectSelectorMode.DROPDOWN,
    "translation_key": "default_activity",
})

__all__ = [
    "TRACK",
    "subentry",
]
