"""Track selection and stop detection settings."""

from __future__ import annotations

from collections.abc import Mapping

import probatio as vol
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult
from homeassistant.helpers.selector import (
    EntitySelector,
    NumberSelector,
    NumberSelectorConfig,
    NumberSelectorMode,
    ObjectSelector,
    Selector,
    TextSelector,
)

Input = Mapping[str, float | list[dict[str, str | float]]]


# Home Assistant registers the subclass when it imports the flow.
class _RouteTimelineFlow(ConfigFlow, domain="route_timeline"):  # simplint: ignore[unused-definition]
    async def async_step_user(self, user_input: Input | None = None) -> ConfigFlowResult:
        self._async_abort_entries_match()
        return self._form("user", user_input)

    def _form(self, step: str, data: Input | None) -> ConfigFlowResult:
        entry = self._get_reconfigure_entry() if step == "reconfigure" else None
        errors = {}
        if data is not None:
            tracks = data["tracks"]
            if not isinstance(tracks, list) or not tracks:
                errors["base"] = "missing_track"
            elif len({row["entity"] for row in tracks}) != len(tracks):
                errors["base"] = "duplicate_track"
            elif not isinstance(data.get("activity_minutes", []), list):
                errors["base"] = "invalid_activity"
            elif entry:
                return self.async_update_reload_and_abort(entry, data=dict(data))
            else:
                return self.async_create_entry(title="Route Timeline", data=dict(data))
        defaults = entry.data if entry else {}
        sensor = EntitySelector({"domain": "sensor"})
        schema = vol.Schema({
            vol.Required("tracks"): ObjectSelector({
                "multiple": True,
                "label_field": "entity",
                "fields": {
                    "entity": {
                        "label": "Person or tracker",
                        "required": True,
                        "selector": EntitySelector({"domain": ["person", "device_tracker"]}),
                    },
                    "activity": {"label": "Activity", "selector": sensor},
                    "places": {"label": "Place", "selector": sensor},
                },
            }),
            vol.Required("radius_m", default=75): _number(10, "m"),
            vol.Required("minimum_minutes", default=10): _number(1, "min"),
            vol.Optional("activity_minutes"): ObjectSelector({
                "multiple": True,
                "label_field": "name",
                "fields": {
                    "name": {"label": "Activity", "required": True, "selector": TextSelector()},
                    "minutes": {"label": "Minimum stay", "required": True, "selector": _number(1, "min")},
                },
            }),
            vol.Required("accuracy_m", default=100): _number(0, "m"),
            vol.Required("speed_kmh", default=300): _number(0, "km/h"),
        })
        return self.async_show_form(
            step_id=step, data_schema=self.add_suggested_values_to_schema(schema, data or defaults), errors=errors
        )

    async def async_step_reconfigure(self, user_input: Input | None = None) -> ConfigFlowResult:
        return self._form("reconfigure", user_input)


def _number(minimum: int, unit: str) -> Selector[NumberSelectorConfig]:
    return NumberSelector({"min": minimum, "mode": NumberSelectorMode.BOX, "unit_of_measurement": unit})


__all__ = []
