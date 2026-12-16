import { mdiHistory } from "@mdi/js";

import { extend, line } from "./extensions";
import type { Position, Segment, Visit } from "./history";

// Stops of one tracker within this distance of each other count as the same place when nothing names them.
const nearby = 150;

export function samePlace(left: Visit, right: Visit) {
  if (left.place_id && right.place_id) return left.place_id === right.place_id;
  if (left.zone || right.zone) return left.zone === right.zone;
  return meters(left.center, right.center) <= nearby;
}

export function meters([longitude, latitude]: Position, [otherLongitude, otherLatitude]: Position) {
  const radians = Math.PI / 180;
  const north = (otherLatitude - latitude) * radians;
  const east = (otherLongitude - longitude) * radians;
  const chord =
    Math.sin(north / 2) ** 2 +
    Math.cos(latitude * radians) * Math.cos(otherLatitude * radians) * Math.sin(east / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(chord));
}

// Days are cut at midnight, so a stay over midnight arrives as two visits that touch; join them back into one.
export function stays(segments: Segment[]) {
  const result: Visit[] = [];
  for (const segment of segments) {
    if (!("center" in segment)) continue;
    const previous = result.at(-1);
    if (previous?.end === segment.start && samePlace(previous, segment))
      result[result.length - 1] = { ...previous, end: segment.end };
    else result.push(segment);
  }
  return result;
}

extend({
  details({ entity, segment }, { rows, text, format, config }) {
    if (!("center" in segment) || config.show_visits === false) return null;
    const visits = stays(
      rows
        .filter((row) => row.entity === entity)
        .map((row) => row.segment)
        .sort((left, right) => left.start - right.start),
    ).filter((visit) => samePlace(visit, segment));
    if (visits.length < 2) return line(mdiHistory, text.firstVisit);
    const total = visits.reduce((sum, visit) => sum + visit.end - visit.start, 0);
    // A stay split at midnight is one visit, so either half finds the joined visit that holds it.
    const index = visits.findIndex((visit) => visit.start <= segment.start && segment.end <= visit.end) + 1;
    const summary = text.visitOf
      .replace("{index}", String(index))
      .replace("{count}", String(visits.length))
      .replace("{average}", format.duration(total / visits.length));
    const previous = visits.filter((visit) => visit.end <= segment.start).at(-1);
    return line(
      mdiHistory,
      previous ? summary + " · " + text.previousVisit.replace("{date}", format.when(previous.start)) : summary,
    );
  },
});
