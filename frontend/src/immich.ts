import { mdiCamera, mdiPlay } from "@mdi/js";
import { html } from "lit";

import { badge, extend, type RowContext } from "./extensions";
import type { Position, Row, Segment } from "./history";
import { icon } from "./icon";
import { meters } from "./visits";

interface Photo {
  id: string;
  taken: number;
  video: boolean;
  link: string;
  thumbnail: string;
  latitude?: number;
  longitude?: number;
}
interface Loaded {
  key: string;
  at: number;
  photos?: Photo[];
}

// Each card shows one span of days, so it keeps one set of photos, and a new span replaces the old one.
const loaded = new WeakMap<RowContext["refresh"], Loaded>();
// Thumbnail links are signed for a day, so a card left open on past days asks again before they expire.
const fresh = 12 * 3600 * 1000;
const retry = 5 * 60 * 1000;

extend({
  badges(row, context) {
    const count = photos(row, context).length;
    return count ? [badge(mdiCamera, context.text.photos.replace("{count}", String(count)), count)] : [];
  },
  details(row, context) {
    const found = photos(row, context);
    if (!found.length) return null;
    const base = address(context.config.immich_url);
    const href = (photo: Photo) => (base ? base + "/photos/" + photo.id : photo.link);
    // A long day of shooting stays one strip; the rest are a tap away in Immich.
    const shown = found.slice(0, 20);
    const rest = found.length - shown.length;
    return html`<div class="photos">
      ${shown.map((photo) => {
        const label = context.format.clock.format(photo.taken * 1000) + " · " + context.text.openPhoto;
        return html`<a href=${href(photo)} target="_blank" rel="noreferrer" title=${label}
          ><img src=${photo.thumbnail} alt=${label} loading="lazy" />${photo.video ? icon(mdiPlay) : null}</a
        >`;
      })}
      ${
        rest
          ? html`<a
              class="more"
              href=${href(found[20])}
              target="_blank"
              rel="noreferrer"
              title=${context.text.photos.replace("{count}", String(rest))}
              >+${rest}</a
            >`
          : null
      }
    </div>`;
  },
});

function address(url: string | undefined) {
  // Only a web address can be a link target; anything else, such as a script URL, falls back to the server's own.
  if (!url || !URL.canParse(url) || !["http:", "https:"].includes(new URL(url).protocol)) return undefined;
  return url.replace(/\/+$/, "");
}

// A car's drive left out of the list for its rider's trip hands its photos to that trip.
function photos(row: Row, context: RowContext) {
  const library = load(context);
  if (!library) return [];
  const found = owners(library, context.all);
  return [row, ...context.ride(row)]
    .flatMap((owner) => found.get(owner) ?? [])
    .sort((left, right) => left.taken - right.taken);
}

// Photos within this distance of a stop or a trip's path count as taken there.
const limit = 1000;
const assigned = new WeakMap<Photo[], { rows: Row[]; owners: Map<Row, Photo[]> }>();

// Each photo shows once, on the same row whatever the filter: a person's before a car's, the one taken nearest, then the
// tracker configured first, which comes first in rows.
function owners(library: Photo[], rows: Row[]) {
  const known = assigned.get(library);
  if (known?.rows === rows) return known.owners;
  const vehicles = new Set(
    rows.flatMap(({ entity, segment }) =>
      "path" in segment && (segment.vehicle || segment.riders?.length || segment.energy_kwh !== undefined)
        ? [segment.vehicle ?? entity]
        : [],
    ),
  );
  const result = new Map<Row, Photo[]>();
  for (const photo of library) {
    const { taken, latitude, longitude } = photo;
    const point: Position | undefined =
      latitude === undefined || longitude === undefined ? undefined : [longitude, latitude];
    const candidates = rows.flatMap((row) => {
      if (taken < row.segment.start || taken > row.segment.end) return [];
      const away = point ? distance(row.segment, point) : 0;
      return away <= limit ? [{ row, away, vehicle: vehicles.has(row.entity) }] : [];
    });
    const owner = candidates
      .sort((left, right) => Number(left.vehicle) - Number(right.vehicle) || left.away - right.away)
      .at(0)?.row;
    if (owner) result.set(owner, [...(result.get(owner) ?? []), photo]);
  }
  assigned.set(library, { rows, owners: result });
  return result;
}

// A photo taken between two sparse fixes of a fast trip can be far from both, so measure to the line between them.
function distance(segment: Segment, point: Position) {
  if ("center" in segment) return meters(segment.center, point);
  return Math.min(
    ...segment.path.map((start, index) => {
      const end = segment.path[index + 1] ?? start;
      const [east, north] = [end[0] - start[0], end[1] - start[1]];
      const scale = Math.cos((start[1] * Math.PI) / 180) ** 2;
      const length = east * east * scale + north * north;
      const share = length
        ? Math.min(1, Math.max(0, ((point[0] - start[0]) * east * scale + (point[1] - start[1]) * north) / length))
        : 0;
      return meters([start[0] + east * share, start[1] + north * share], point);
    }),
  );
}

function load({ hass, config, all: rows, refresh }: RowContext) {
  if (config.immich === false || !hass.config.components.includes("immich")) return undefined;
  // Whole UTC days keep live positions and the tracker filter from asking again.
  const day = 86400;
  const start = Math.floor(Math.min(...rows.map((row) => row.segment.start)) / day) * day;
  const end = Math.max(Math.ceil(Math.max(...rows.map((row) => row.segment.end)) / day) * day, start + day);
  const key = String(start) + "-" + String(end);
  const current = loaded.get(refresh);
  const age = current ? Date.now() - current.at : Infinity;
  if (current?.key === key && age < (current.photos ? fresh : retry)) return current.photos;
  const request: Loaded = { key, at: Date.now(), photos: current?.key === key ? current.photos : undefined };
  loaded.set(refresh, request);
  void hass
    .callWS<{ photos: Photo[] }>({
      type: "route_timeline/photos",
      start: new Date(start * 1000).toISOString(),
      end: new Date(end * 1000).toISOString(),
    })
    .then(
      (result) => {
        if (loaded.get(refresh) !== request) return;
        loaded.set(refresh, { key, at: Date.now(), photos: result.photos });
        refresh();
      },
      () => {
        // Without Immich the card stays as it was and asks again a few minutes later.
      },
    );
  return request.photos;
}
