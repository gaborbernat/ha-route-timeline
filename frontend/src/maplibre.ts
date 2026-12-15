import { setWorkerUrl } from "maplibre-gl";
export { default as sheet } from "maplibre-gl/dist/maplibre-gl.css?inline";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

setWorkerUrl(worker);

export { LngLatBounds, Map, Marker, NavigationControl, ScaleControl } from "maplibre-gl";
