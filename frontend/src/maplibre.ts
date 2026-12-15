import { setWorkerUrl } from "maplibre-gl";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

export { default as sheet } from "maplibre-gl/dist/maplibre-gl.css?inline";

setWorkerUrl(worker);

export { LngLatBounds, Map, Marker, NavigationControl, ScaleControl } from "maplibre-gl";
