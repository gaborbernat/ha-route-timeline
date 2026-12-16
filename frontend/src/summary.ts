import type { Row, Segment, Visit } from "./history";
import { mode } from "./modes";
import { samePlace, stays } from "./visits";

export interface Place {
  visit: Visit;
  visits: number;
  total: number;
  last: number;
}
export interface Activity {
  name: string | null;
  distance: number;
  time: number;
}
export interface Totals {
  distance: number;
  trips: number;
  stops: number;
  home: number;
  away: number;
  missing: number;
  activities: Activity[];
  places: Place[];
}

export function totals(rows: Row[], home: string | undefined): Totals {
  const segments = rows.map(({ segment }) => segment).sort((left, right) => left.start - right.start);
  const activities = new Map<string | null, Activity>();
  let trips = 0;
  let previous: Segment | undefined;
  for (const segment of segments) {
    if ("path" in segment) {
      // A trip split by midnight or by an activity change is still one trip.
      if (!previous || !("path" in previous) || previous.end !== segment.start) trips++;
      const name = mode(segment);
      const activity = activities.get(name) ?? { name, distance: 0, time: 0 };
      activity.distance += segment.distance_m;
      activity.time += segment.end - segment.start;
      activities.set(name, activity);
    }
    previous = segment;
  }
  const visits = stays(segments);
  const places: Place[] = [];
  for (const visit of visits) {
    const place = places.find((known) => samePlace(known.visit, visit));
    const length = visit.end - visit.start;
    if (place) {
      place.visits++;
      place.total += length;
      place.last = visit.start;
    } else places.push({ visit, visits: 1, total: length, last: visit.start });
  }
  const recorded = segments.reduce((sum, { start, end }) => sum + end - start, 0);
  const atHome = visits.filter(({ zone }) => zone === home);
  const homeTime = atHome.reduce((sum, { start, end }) => sum + end - start, 0);
  // A tracker that stops reporting leaves gaps between its segments; counting them as away would overstate it.
  const span = Math.max(...segments.map(({ end }) => end)) - segments[0].start;
  return {
    distance: [...activities.values()].reduce((sum, { distance }) => sum + distance, 0),
    trips,
    stops: visits.length,
    home: homeTime,
    away: recorded - homeTime,
    missing: span - recorded,
    activities: [...activities.values()].sort((left, right) => right.distance - left.distance),
    places: places.sort((left, right) => right.total - left.total),
  };
}
