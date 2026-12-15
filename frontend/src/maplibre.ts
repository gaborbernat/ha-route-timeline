import { setWorkerUrl } from "maplibre-gl";
import css from "maplibre-gl/dist/maplibre-gl.css?inline";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(worker);

// One sheet per page, so each map restart adopts the stylesheet the browser already parsed.
export const sheet = new CSSStyleSheet();
sheet.replaceSync(css);

export { LngLatBounds, Map, Marker, NavigationControl, ScaleControl } from "maplibre-gl";
