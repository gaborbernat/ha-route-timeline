import { mdiAccountMultiple, mdiCar, mdiCellphone } from "@mdi/js";
import { html } from "lit";

import { extend, line } from "./extensions";
import type { Row, Segment, Trip } from "./history";
import { mode, modeName } from "./modes";

extend({
  details(row, { hass, all, text, format, ride, config }) {
    if (config.show_rides === false) return null;
    const drives = ride(row);
    const segment = carried(row.segment, drives);
    if (!("path" in segment)) return null;
    const name = (entity: string) =>
      all.find((known) => known.entity === entity)?.name ?? hass.states[entity]?.attributes.friendly_name ?? entity;
    // The car's own drive is left out of the list, so the rider's trip says how far the car went.
    const car = drives.length
      ? line(
          mdiCar,
          text.carDrive
            .replace("{name}", name(drives[0].entity))
            .replace("{distance}", format.distance(segment.distance_m)),
        )
      : null;
    // A person's row shows the car's drive, where the person is already named.
    const others = segment.riders?.filter((entity) => entity !== row.entity) ?? [];
    const riders = others.length
      ? line(
          mdiAccountMultiple,
          text.riders.replace("{names}", new Intl.ListFormat(hass.language).format(others.map(name))),
        )
      : null;
    // A ride counts as driving, so what the phone itself reported says so here.
    const own = row.segment;
    const reported =
      "path" in own && own.activity && own.activity !== mode(own)
        ? line(mdiCellphone, text.reportedAs.replace("{activity}", modeName(own.activity, text)))
        : null;
    return car || riders || reported ? html`${car}${riders}${reported}` : null;
  },
  actions(row, { ride, text, show, config }) {
    const drive = config.show_rides === false ? undefined : ride(row).at(0);
    return drive
      ? [
          html`<button
            @click=${() => {
              show(drive);
            }}
          >
            ${text.showCar}
          </button>`,
        ]
      : [];
  },
});

// A person riding in a tracked car records the same drive as the car. Their trip stands for both, so the car's drive and
// the stop where it parked afterwards leave the list, and the rider's longest overlapping trip carries the drive.
export function shared(rows: Row[]) {
  const hidden = new Set<Row>();
  const rides = new Map<Row, Row[]>();
  for (const car of rows) {
    const drive = car.segment;
    if (!("path" in drive) || !drive.riders?.length) continue;
    const overlap = ({ segment }: Row) => Math.min(segment.end, drive.end) - Math.max(segment.start, drive.start);
    const riders = rows.filter(
      (row) =>
        "path" in row.segment &&
        row.segment.vehicle === car.entity &&
        drive.riders?.includes(row.entity) &&
        overlap(row) > 0,
    );
    if (!riders.length) continue;
    hidden.add(car);
    const parked = rows.find(
      ({ entity, segment }) => entity === car.entity && "center" in segment && segment.start === drive.end,
    );
    // A stop where the car charged has news of its own, so it stays in the list.
    if (parked && "center" in parked.segment && !parked.segment.charging_s) hidden.add(parked);
    for (const trips of Map.groupBy(riders, ({ entity }) => entity).values()) {
      const trip = trips.reduce((best, candidate) => (overlap(candidate) > overlap(best) ? candidate : best));
      rides.set(trip, [...(rides.get(trip) ?? []), car]);
    }
  }
  return { hidden, rides };
}

// A phone's one trip can span drives the car split at a short stop; they count as one drive for its energy and riders.
export function carried(segment: Segment, drives: Row[]): Segment {
  if (!drives.length) return segment;
  const [first, ...rest] = drives.map((drive) => drive.segment as Trip);
  if (!rest.length) return first;
  const last = rest[rest.length - 1];
  const total = (pick: (trip: Trip) => number | undefined) => {
    const values = [first, ...rest].map(pick);
    return values.every((value) => value !== undefined) ? values.reduce((sum, value) => sum + value, 0) : undefined;
  };
  return {
    ...first,
    end: last.end,
    distance_m: [first, ...rest].reduce((sum, { distance_m }) => sum + distance_m, 0),
    energy_kwh: total(({ energy_kwh }) => energy_kwh),
    odometer_m: total(({ odometer_m }) => odometer_m),
    battery: first.battery && last.battery ? [first.battery[0], last.battery[1]] : undefined,
    riders: [...new Set([first, ...rest].flatMap(({ riders }) => riders ?? []))],
  };
}
