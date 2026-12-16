import { mdiAccountMultiple } from "@mdi/js";

import { extend, line } from "./extensions";
import type { Row } from "./history";

extend({
  details(row, { hass, all, text, ride }) {
    const { segment } = ride(row) ?? row;
    if (!("path" in segment)) return null;
    // A person's row shows the car's drive, where the person is already named.
    const others = segment.riders?.filter((entity) => entity !== row.entity) ?? [];
    if (!others.length) return null;
    const names = others.map(
      (entity) =>
        all.find((known) => known.entity === entity)?.name ?? hass.states[entity]?.attributes.friendly_name ?? entity,
    );
    return line(mdiAccountMultiple, text.riders.replace("{names}", new Intl.ListFormat(hass.language).format(names)));
  },
});

// A person riding in a tracked car records the same drive as the car. Their trip stands for both, so the car's trip and
// the stop where it parked afterwards leave the list, and each rider's longest overlapping trip carries the car's drive.
export function shared(rows: Row[]) {
  const hidden = new Set<Row>();
  const rides = new Map<Row, Row>();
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
    if (parked) hidden.add(parked);
    for (const trips of Map.groupBy(riders, ({ entity }) => entity).values())
      rides.set(
        trips.reduce((best, trip) => (overlap(trip) > overlap(best) ? trip : best)),
        car,
      );
  }
  return { hidden, rides };
}
