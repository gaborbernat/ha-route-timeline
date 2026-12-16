"""Daily totals, the current stay and the last trip of each exposed track."""

from __future__ import annotations

import asyncio
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from functools import partial
from typing import TYPE_CHECKING, Final

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticData, StatisticMeanType, StatisticMetaData
from homeassistant.components.recorder.statistics import async_import_statistics, get_metadata
from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import UnitOfLength, UnitOfTime
from homeassistant.core import callback
from homeassistant.util import dt as dt_util
from homeassistant.util.unit_conversion import DistanceConverter, DurationConverter

from .track import TrackEntity

if TYPE_CHECKING:
    from collections.abc import Callable

    from homeassistant.config_entries import ConfigEntry, ConfigSubentry
    from homeassistant.core import HomeAssistant
    from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

    from .engine.day import Route
    from .live import Summary, Today


@dataclass(frozen=True, kw_only=True, slots=True)
class _Description(SensorEntityDescription):
    value: Callable[[Summary], float | datetime | None]
    attributes: Callable[[Summary], dict[str, str | float | None]] = lambda _: {}
    # The amount a route adds to a daily total, which past days are rebuilt from.
    amount: Callable[[Route], float] | None = None
    unit_class: str | None = None


# Home Assistant loads and awaits the platform setup by name.
async def async_setup_entry(  # ruff: ignore[unused-async]  # simplint: ignore[unexported-public-name, unused-definition]
    _hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback
) -> None:
    runtime = entry.runtime_data
    for track in runtime.exposed:
        async_add_entities(
            [_Sensor(runtime.today, track, description) for description in _DESCRIPTIONS],
            config_subentry_id=track.subentry_id,
        )


class _Sensor(TrackEntity, SensorEntity):
    def __init__(self, today: Today, track: ConfigSubentry, description: _Description) -> None:
        super().__init__(today, track, description.key)
        self.entity_description = self.description = description
        self._show()

    def _show(self) -> None:
        current = self.coordinator.data[self.track]
        self._attr_native_value = self.description.value(current)
        self._attr_extra_state_attributes = self.description.attributes(current)
        self._attr_last_reset = dt_util.start_of_local_day(current.day) if self.description.amount else None

    @callback
    def _handle_coordinator_update(self) -> None:
        self._show()
        super()._handle_coordinator_update()

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if (amount := self.description.amount) is not None:
            self.coordinator.entry.async_create_background_task(
                self.hass, self._backfill(amount), f"route_timeline backfill {self.entity_id}"
            )

    async def _backfill(self, amount: Callable[[Route], float]) -> None:
        recorder = get_instance(self.hass)
        await recorder.async_block_till_done()
        # Only a sensor with no statistics yet is rebuilt; once they exist, even purged or missed days stay as they are.
        if await recorder.async_add_executor_job(partial(get_metadata, self.hass, statistic_ids={self.entity_id})):
            return
        first = (
            dt_util
            .start_of_local_day(dt_util.now().date() - timedelta(days=recorder.keep_days))
            .astimezone(UTC)
            .replace(minute=0)
        )
        end = dt_util.utcnow().replace(minute=0, second=0, microsecond=0)
        routes = await asyncio.shield(self.coordinator.routes(self.track, dt_util.as_local(first).date()))
        # The rebuilt hours carry each day's amount as their state, and a sum of zero: the recorder starts its own
        # sum at zero, so the change and sum views begin at the opt-in without a drop.
        async_import_statistics(self.hass, self._metadata(), _hours(amount, routes, first, end))

    def _metadata(self) -> StatisticMetaData:
        return StatisticMetaData(
            mean_type=StatisticMeanType.NONE,
            has_sum=True,
            name=None,
            source="recorder",
            statistic_id=self.entity_id,
            unit_class=self.description.unit_class,
            unit_of_measurement=self.description.native_unit_of_measurement,
        )


def _hours(
    amount: Callable[[Route], float], routes: list[Route], first: datetime, end: datetime
) -> list[StatisticData]:
    hour = timedelta(hours=1)
    # Split each route at hour and local midnight boundaries; in half-hour time zones a day starts mid-hour.
    added: defaultdict[datetime, defaultdict[date, float]] = defaultdict(lambda: defaultdict(float))
    for route in routes:
        rate = amount(route) / (route["end"] - route["start"])
        moment = max(route["start"], first.timestamp())
        while moment < min(route["end"], end.timestamp()):
            current = dt_util.utc_from_timestamp(moment)
            start = current.replace(minute=0, second=0, microsecond=0)
            day = dt_util.as_local(current).date()
            cut = min(
                (start + hour).timestamp(),
                dt_util.start_of_local_day(day + timedelta(days=1)).timestamp(),
                route["end"],
            )
            added[start][day] += rate * (cut - moment)
            moment = cut
    rows: list[StatisticData] = []
    state = 0.0
    today = None
    while first < end:
        # A row's state is the day's amount at the end of its hour.
        if (day := dt_util.as_local(first + hour - timedelta(microseconds=1)).date()) != today:
            today, state = day, 0.0
        state += added.get(first, {}).get(day, 0.0)
        rows.append(StatisticData(start=first, state=state, sum=0.0, last_reset=dt_util.start_of_local_day(day)))
        first += hour
    return rows


def _time(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


_DESCRIPTIONS: Final[tuple[_Description, ...]] = (
    _Description(
        key="distance_today",
        device_class=SensorDeviceClass.DISTANCE,
        state_class=SensorStateClass.TOTAL,
        native_unit_of_measurement=UnitOfLength.KILOMETERS,
        suggested_display_precision=1,
        value=lambda summary: round(summary.distance_km, 3),
        amount=lambda route: route["distance_m"] / 1000,
        unit_class=DistanceConverter.UNIT_CLASS,
    ),
    _Description(
        key="driving_time_today",
        device_class=SensorDeviceClass.DURATION,
        state_class=SensorStateClass.TOTAL,
        native_unit_of_measurement=UnitOfTime.MINUTES,
        suggested_display_precision=0,
        value=lambda summary: round(summary.driving_min, 1),
        amount=lambda route: (route["end"] - route["start"]) / 60 if route["activity"] == "Driving" else 0,
        unit_class=DurationConverter.UNIT_CLASS,
    ),
    _Description(
        key="stay_started",
        device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda summary: summary.stay.start if summary.stay else None,
        attributes=lambda summary: {
            "zone": summary.stay.zone if summary.stay else None,
            "place": summary.stay.place if summary.stay else None,
        },
    ),
    _Description(
        key="last_trip",
        device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda summary: summary.trip.end if summary.trip else None,
        attributes=lambda summary: {
            "start": _time(summary.trip.start) if summary.trip else None,
            "distance_km": round(summary.trip.distance_km, 2) if summary.trip else None,
            "activity": summary.trip.activity if summary.trip else None,
        },
    ),
)

__all__ = []
