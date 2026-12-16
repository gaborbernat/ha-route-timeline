import { mdiCamera } from "@mdi/js";
import { html } from "lit";

import { badge, extend, type RowContext } from "./extensions";
import type { Position, Segment } from "./history";
import { meters } from "./visits";

interface Photo {
  id: string;
  taken: number;
  video: boolean;
  thumbnail: string;
  latitude?: number;
  longitude?: number;
}
interface Library {
  link: string;
  photos: Photo[];
}

// Each card shows one span of days, so it keeps one library, and a new span replaces the old one.
const loaded = new WeakMap<RowContext["refresh"], { key: string; library?: Library }>();

extend({
  badges({ segment }, context) {
    const count = photos(segment, context)?.found.length;
    return count ? [badge(mdiCamera, context.text.photos.replace("{count}", String(count)), count)] : [];
  },
  details({ segment }, context) {
    const matched = photos(segment, context);
    if (!matched?.found.length) return null;
    const { found, library } = matched;
    const base = (context.config.immich_url ?? library.link).replace(/\/+$/, "");
    // A long day of shooting stays one strip; the rest are a tap away in Immich.
    const shown = found.slice(0, 20);
    const rest = found.length - shown.length;
    return html`<div class="photos">
      ${shown.map(
        (photo) =>
          html`<a href=${base + "/photos/" + photo.id} target="_blank" rel="noreferrer" title=${context.text.openPhoto}
            ><img src=${photo.thumbnail} alt=${context.text.openPhoto} loading="lazy"
          /></a>`,
      )}
      ${
        rest
          ? html`<a class="more" href=${base + "/photos/" + found[20].id} target="_blank" rel="noreferrer">+${rest}</a>`
          : null
      }
    </div>`;
  },
});

function photos(segment: Segment, context: RowContext) {
  const library = load(context);
  if (!library) return undefined;
  // Another tracker's stop at the same time is somewhere else, so a geotagged photo must also be near the segment.
  const places: Position[] = "center" in segment ? [segment.center] : segment.path;
  const found = library.photos.filter(({ taken, latitude, longitude }) => {
    if (taken < segment.start || taken > segment.end) return false;
    if (latitude === undefined || longitude === undefined) return true;
    return places.some((place) => meters(place, [longitude, latitude]) <= 1000);
  });
  return { found, library };
}

function load({ hass, config, rows, refresh }: RowContext) {
  if (config.immich === false || !hass.config.components.includes("immich")) return undefined;
  // Whole hours keep a live day from asking again on every new position.
  const start = Math.floor(Math.min(...rows.map((row) => row.segment.start)) / 3600) * 3600;
  const end = Math.max(Math.ceil(Math.max(...rows.map((row) => row.segment.end)) / 3600) * 3600, start + 3600);
  const key = String(start) + "-" + String(end);
  const current = loaded.get(refresh);
  if (current?.key === key) return current.library;
  const request = { key };
  loaded.set(refresh, request);
  void hass
    .callWS<Library>({
      type: "route_timeline/photos",
      start: new Date(start * 1000).toISOString(),
      end: new Date(end * 1000).toISOString(),
    })
    .then(
      (library) => {
        if (loaded.get(refresh) !== request) return;
        loaded.set(refresh, { key, library });
        refresh();
      },
      () => {
        // Without Immich the card stays as it was; a later range asks again.
      },
    );
  return undefined;
}
