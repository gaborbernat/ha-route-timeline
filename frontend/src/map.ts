import type { FeatureCollection } from "geojson";
import { css, html, LitElement, unsafeCSS } from "lit";
import { type GeoJSONSource, LngLatBounds, Map as MapLibre, NavigationControl, setWorkerUrl } from "maplibre-gl";
import sheet from "maplibre-gl/dist/maplibre-gl.css?inline";
import worker from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

import type { Config } from "./editor";
import type { Hass, Position, Row } from "./history";
import { type Messages, messages } from "./locale";

setWorkerUrl(worker);

export class RouteMap extends LitElement {
  static styles = [
    unsafeCSS(sheet),
    css`
      :host {
        display: block;
        position: relative;
        height: 100%;
        background: var(--secondary-background-color, #eee);
      }
      #map {
        position: absolute;
        inset: 0;
      }
      span[role="status"] {
        position: absolute;
        bottom: 1rem;
        left: 1rem;
        padding: 6px;
        background: var(--card-background-color, white);
        border-radius: 5px;
      }
    `,
  ];
  private text = messages();
  private map?: MapLibre;
  private resize?: ResizeObserver;
  private refresh?: number;
  private token = "";
  private rows: Row[] = [];
  private error = false;
  private ready = false;
  private generation = 0;
  private satellite = false;

  protected render() {
    return html`<div id="map"></div>
      ${this.error ? html`<span role="status">${this.text.mapError}</span>` : null}`;
  }

  async start(
    hass: Hass,
    { satellite_tile_url: tiles, satellite_attribution: attribution, show_zones }: Config,
    text: Messages,
  ) {
    this.text = text;
    this.stop();
    const current = this.generation;
    const renew = async () => {
      const data = await hass.callWS<{ token: string }>({ type: "map_tiles/access_token" });
      if (current === this.generation) this.token = data.token;
    };
    try {
      await Promise.all([renew(), this.updateComplete]);
      if (current !== this.generation) return;
      this.refresh = window.setInterval(
        () =>
          void renew().catch(() => {
            this.failed();
          }),
        1200000,
      );
      const container = this.renderRoot.querySelectorAll<HTMLElement>("#map")[0];
      const map = (this.map = new MapLibre({
        container,
        locale: {
          "Map.Title": this.text.title,
          "NavigationControl.ZoomIn": this.text.zoomIn,
          "NavigationControl.ZoomOut": this.text.zoomOut,
          "AttributionControl.ToggleAttribution": this.text.attribution,
        },
        center: [0, 0],
        zoom: 1,
        attributionControl: { compact: true },
        transformRequest: (url) =>
          url.startsWith(location.origin + "/api/map_tiles/")
            ? { url, headers: { "X-Map-Tiles-Token": this.token } }
            : { url },
        style: {
          version: 8,
          sources: {
            base: {
              type: "raster",
              tiles: [location.origin + "/api/map_tiles/raster/{z}/{x}/{y}.png"],
              tileSize: 256,
              maxzoom: 19,
              attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            },
          },
          layers: [{ id: "base", type: "raster", source: "base" }],
        },
      }));
      map.addControl(new NavigationControl({ showCompass: false }));
      this.resize = new ResizeObserver(() => map.resize());
      this.resize.observe(container);
      map.on("load", () => {
        if (current !== this.generation) return;
        if (tiles) {
          map.addSource("satellite", { type: "raster", tiles: [tiles], tileSize: 256, attribution });
          map.addLayer({ id: "imagery", type: "raster", source: "satellite", layout: { visibility: "none" } });
        }
        if (show_zones) {
          map.addSource("zones", { type: "geojson", data: zones(hass) });
          map.addLayer({
            id: "areas",
            source: "zones",
            type: "fill",
            paint: { "fill-color": "#3478aa", "fill-opacity": 0.18 },
          });
          map.addLayer({
            id: "edges",
            source: "zones",
            type: "line",
            paint: { "line-color": "#3478aa", "line-width": 1 },
          });
        }
        map.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        map.addLayer({
          id: "paths",
          source: "routes",
          type: "line",
          filter: ["==", ["geometry-type"], "LineString"],
          paint: { "line-color": ["get", "color"], "line-width": 5 },
          layout: { "line-join": "round", "line-cap": "round" },
        });
        map.addLayer({
          id: "stops",
          source: "routes",
          type: "circle",
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-color": ["get", "color"],
            "circle-radius": 7,
            "circle-stroke-width": 2,
            "circle-stroke-color": "white",
          },
        });
        const arrow = new Uint8Array(16 * 16 * 4);
        for (let y = 0; y < 16; y++)
          for (let x = 0; x < 16; x++)
            if (Math.abs(x - 11 + Math.abs(y - 8)) < 2) arrow.fill(255, (y * 16 + x) * 4, (y * 16 + x + 1) * 4);
        map.addImage("arrow", { width: 16, height: 16, data: arrow });
        map.addLayer({
          id: "directions",
          source: "routes",
          type: "symbol",
          filter: ["==", ["geometry-type"], "LineString"],
          layout: {
            "symbol-placement": "line",
            "symbol-spacing": 90,
            "icon-image": "arrow",
            "icon-size": 0.68,
            "icon-keep-upright": false,
          },
        });
        this.ready = true;
        this.toggle(this.satellite);
        this.draw(this.rows);
      });
    } catch {
      if (current === this.generation) this.failed();
    }
  }

  private failed() {
    this.error = true;
    this.requestUpdate();
  }

  toggle(enabled: boolean) {
    this.satellite = enabled;
    if (this.ready && this.map?.getLayer("imagery")) {
      this.map.setLayoutProperty("imagery", "visibility", enabled ? "visible" : "none");
      this.map.setLayoutProperty("base", "visibility", enabled ? "none" : "visible");
    }
  }

  draw(rows: Row[]) {
    this.rows = rows;
    if (!this.ready) return;
    const project = longitudeWindow();
    const data: FeatureCollection = {
      type: "FeatureCollection",
      features: rows.map(({ segment, color }) => ({
        type: "Feature",
        properties: { color },
        geometry:
          "center" in segment
            ? { type: "Point", coordinates: project(segment.center) }
            : { type: "LineString", coordinates: segment.path.map(project) },
      })),
    };
    void this.map?.getSource<GeoJSONSource>("routes")?.setData(data);
    this.fit(rows);
  }

  fit(rows: Row[]) {
    const bounds = new LngLatBounds();
    const project = longitudeWindow();
    for (const { segment } of rows)
      for (const point of "center" in segment ? [segment.center] : segment.path) bounds.extend(project(point));
    if (!bounds.isEmpty()) this.map?.fitBounds(bounds, { padding: 38, maxZoom: 16, duration: 0 });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stop();
  }

  private stop() {
    this.generation++;
    this.ready = false;
    this.rows = [];
    this.satellite = false;
    this.error = false;
    this.requestUpdate();
    this.resize?.disconnect();
    window.clearInterval(this.refresh);
    this.map?.remove();
    this.map = undefined;
  }
}
customElements.define("route-timeline-map", RouteMap);

// Keep routes across the date line in the same copy of the world.
function longitudeWindow() {
  let anchor: number | undefined;
  return ([longitude, latitude]: Position): Position => {
    anchor = longitude + 360 * Math.round(((anchor ?? longitude) - longitude) / 360);
    return [anchor, latitude];
  };
}

function zones(hass: Hass): FeatureCollection {
  const result: FeatureCollection = { type: "FeatureCollection", features: [] };
  for (const [entity, state] of Object.entries(hass.states)) {
    const { latitude, longitude, radius, passive } = state?.attributes ?? {};
    if (!entity.startsWith("zone.") || passive || latitude === undefined || longitude === undefined || !radius)
      continue;
    const degrees = ((radius / 6371000) * 180) / Math.PI;
    const width = degrees / Math.cos((latitude * Math.PI) / 180);
    const ring = Array.from({ length: 64 }, (_, index) => {
      const angle = (index * Math.PI) / 32;
      return [longitude + width * Math.cos(angle), latitude + degrees * Math.sin(angle)];
    });
    ring.push(ring[0]);
    result.features.push({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } });
  }
  return result;
}

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-map": RouteMap;
  }
}
