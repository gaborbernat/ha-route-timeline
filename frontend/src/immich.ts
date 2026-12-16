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

function photos({ entity, segment }: Row, context: RowContext) {
  const library = load(context);
  if (!library) return [];
  return library.filter(({ taken, latitude, longitude }) => {
    if (taken < segment.start || taken > segment.end) return false;
    // Without a position, a photo belongs to this row only if no other tracker was somewhere else at that time.
    if (latitude === undefined || longitude === undefined)
      return !context.rows.some(
        (row) => row.entity !== entity && row.segment.start <= taken && taken <= row.segment.end,
      );
    return near(segment, [longitude, latitude]);
  });
}

// A photo taken between two sparse fixes of a fast trip can be far from both, so measure to the line between them.
function near(segment: Segment, point: Position) {
  const limit = 1000;
  if ("center" in segment) return meters(segment.center, point) <= limit;
  return segment.path.some((start, index) => {
    const end = segment.path[index + 1] ?? start;
    const [east, north] = [end[0] - start[0], end[1] - start[1]];
    const scale = Math.cos((start[1] * Math.PI) / 180) ** 2;
    const length = east * east * scale + north * north;
    const share = length
      ? Math.min(1, Math.max(0, ((point[0] - start[0]) * east * scale + (point[1] - start[1]) * north) / length))
      : 0;
    return meters([start[0] + east * share, start[1] + north * share], point) <= limit;
  });
}

function load({ hass, config, rows, refresh }: RowContext) {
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
