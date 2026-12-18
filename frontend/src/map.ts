import type { FeatureCollection, Geometry, Point as GeoPoint } from "geojson";
import { adoptStyles, css, type CSSResult, html, LitElement, unsafeCSS } from "lit";
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibre, Marker, RasterTileSource } from "maplibre-gl";
import pRetry, { AbortError } from "p-retry";

import type { Config } from "./editor";
import type { Hass, Position, Row } from "./history";
import { imperial, type Messages, messages } from "./locale";
import type * as Library from "./maplibre";
import { stays } from "./visits";

// Home Assistant loads the card module on every page, so only pages that show a map load MapLibre.
let maplibre: typeof Library;
// Parsed once per page, so each map restart adopts the same stylesheet.
let maplibreStyles: CSSResult | undefined;

export interface Layers {
  satellite: boolean;
  heatmap: boolean;
  points: boolean;
}
export interface LocationMarker {
  name: string;
  position: Position;
  color: string;
}
interface Selection {
  states: Hass["states"];
  rows: Row[];
  highlight?: Row;
  markers: LocationMarker[];
}

export class RouteMap extends LitElement {
  static styles = [
    css`
      :host {
        display: block;
        position: relative;
        /* Keeps MapLibre's controls and gesture hint below the timeline panel and the fit button. */
        isolation: isolate;
        height: 100%;
        container-type: size;
        background: var(--secondary-background-color, #eee);
      }
      .maplibregl-cooperative-gesture-screen {
        padding-left: var(--covered-left, 1rem);
        padding-right: var(--covered-right, 1rem);
      }
      #map {
        position: absolute;
        inset: 0;
      }
      :host([dark]) .maplibregl-ctrl-group,
      :host([dark]) .maplibregl-ctrl-attrib {
        filter: invert(0.9);
      }
      @media (pointer: coarse) {
        .maplibregl-ctrl-group button {
          width: 44px;
          height: 44px;
        }
      }
      /* Below this height the scale ruler runs into the zoom and fit buttons, so a short card drops it. */
      @container (max-height: 189px) {
        .maplibregl-ctrl-scale {
          display: none;
        }
      }
      .person {
        width: 28px;
        height: 28px;
        border-radius: 50%;
        border: 3px solid white;
        display: grid;
        place-items: center;
        color: white;
        font-size: 14px;
        font-weight: 700;
        box-shadow: 0 1px 5px #0005;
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
  insets!: () => { left: number; right: number };
  private config: Config = {};
  private selection: Selection = { rows: [], markers: [], states: {} };
  private readonly markers: Marker[] = [];
  private areas: Position[] = [];
  private text = messages();
  private map?: MapLibre;
  private resize?: ResizeObserver;
  private refresh?: number;
  private token = "";
  private error = false;
  private ready = false;
  private fitted = false;
  // A pan or zoom by the viewer holds the view until the selection changes or they ask to fit again.
  private moved = false;
  private generation = 0;
  private layers: Layers = { satellite: false, heatmap: false, points: false };
  private gestures = true;

  // Outside a panel view the card scrolls with the dashboard, so one finger and the wheel have to scroll the page.
  set cooperative(enabled: boolean) {
    this.gestures = enabled;
    if (enabled) this.map?.cooperativeGestures.enable();
    else this.map?.cooperativeGestures.disable();
  }

  protected render() {
    return html`<div id="map"></div>
      ${this.error ? html`<span role="status">${this.text.mapError}</span>` : null}`;
  }

  async start(hass: Hass, config: Config, text: Messages) {
    this.text = text;
    // A new theme or language rebuilds the map, which keeps the view the viewer chose.
    const camera =
      this.moved && this.map
        ? {
            center: this.map.getCenter(),
            zoom: this.map.getZoom(),
            bearing: this.map.getBearing(),
            pitch: this.map.getPitch(),
          }
        : undefined;
    this.stop();
    this.moved = this.fitted = camera !== undefined;
    this.config = config;
    this.selection.states = hass.states;
    const current = this.generation;
    const renew = () => this.renew(hass, current);
    const dark = config.theme_mode === "dark" || (config.theme_mode !== "light" && hass.themes?.darkMode);
    this.toggleAttribute("dark", Boolean(dark));
    this.toggleAttribute("scale", Boolean(config.scale_ruler));
    try {
      [maplibre] = await Promise.all([import("./maplibre"), renew(), this.updateComplete]);
      if (current !== this.generation) return;
      // MapLibre's stylesheet ships in its chunk and goes first, so the overrides below still win.
      adoptStyles(this.renderRoot as ShadowRoot, [
        (maplibreStyles ??= unsafeCSS(maplibre.sheet)),
        ...RouteMap.elementStyles,
      ]);
      const rtl = document.documentElement.dir === "rtl";
      const container = this.renderRoot.querySelectorAll<HTMLElement>("#map")[0];
      const map = (this.map = new maplibre.Map({
        container,
        locale: {
          "Map.Title": this.text.title,
          "NavigationControl.ZoomIn": this.text.zoomIn,
          "NavigationControl.ZoomOut": this.text.zoomOut,
          "AttributionControl.ToggleAttribution": this.text.mapAttribution,
          "CooperativeGesturesHandler.WindowsHelpText": this.text.wheelZoom,
          "CooperativeGesturesHandler.MacHelpText": this.text.wheelZoom.replace("Ctrl", "⌘"),
          "CooperativeGesturesHandler.MobileHelpText": this.text.twoFingers,
        },
        cooperativeGestures: this.gestures,
        center: camera?.center ?? [0, 0],
        zoom: camera?.zoom ?? 1,
        bearing: camera?.bearing ?? 0,
        pitch: camera?.pitch ?? 0,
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
              tiles: [tiles()],
              tileSize: 256,
              maxzoom: 19,
              attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
            },
          },
          layers: [
            {
              id: "base",
              type: "raster",
              source: "base",
              // Invert only the base tiles so routes and satellite imagery keep their colors.
              paint: dark
                ? {
                    "raster-brightness-min": 1,
                    "raster-brightness-max": 0.1,
                    "raster-hue-rotate": 180,
                    "raster-saturation": -0.35,
                  }
                : {},
            },
          ],
        },
      }));
      this.refresh = window.setInterval(
        () =>
          void renew().then(
            () => {
              this.status(current, false);
            },
            () => {
              this.status(current, true);
            },
          ),
        1200000,
      );
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), rtl ? "top-left" : "top-right");
      if (config.scale_ruler)
        map.addControl(
          new maplibre.ScaleControl({
            unit: imperial(hass.config.unit_system.length, config.distance_unit) ? "imperial" : "metric",
          }),
          rtl ? "bottom-left" : "bottom-right",
        );
      // Only the viewer's own gestures and buttons carry an originalEvent; a fit does not.
      map.on("movestart", ({ originalEvent }) => {
        if (originalEvent) this.moved = true;
      });
      this.resize = new ResizeObserver(() => {
        this.relayout();
      });
      this.resize.observe(container);
      map.on("load", () => {
        if (current !== this.generation) return;
        this.background(map);
        this.paths(map);
        this.pick(map);
        this.ready = true;
        this.toggleAttribute("ready", true);
        // The routes come first, so a failing optional layer cannot leave the map blank.
        // Only a view carried over from the previous map skips the first fit; a gesture before load does not.
        this.draw(this.selection, !this.fitted);
        this.toggle(this.layers);
      });
    } catch {
      this.status(current, true);
    }
  }

  // Home Assistant drops its tile tokens when it restarts, so a reconnect needs a fresh one, not a new map.
  async reconnect(hass: Hass, config: Config, text: Messages) {
    if (!this.map) {
      await this.start(hass, config, text);
      return;
    }
    const current = this.generation;
    const map = this.map;
    try {
      // Home Assistant can answer before its map tiles integration is back, so the token is asked for again shortly.
      await pRetry(
        async () => {
          if (current !== this.generation) throw new AbortError("The map was replaced");
          try {
            await this.renew(hass, current);
          } catch (error) {
            // Home Assistant rejects with plain objects, which p-retry refuses to retry.
            throw new Error((error as { message?: string }).message ?? String(error), { cause: error });
          }
        },
        {
          retries: 5,
          minTimeout: 5000,
          onFailedAttempt: () => {
            this.status(current, true);
          },
        },
      );
    } catch {
      return;
    }
    // A restyle or a view switch while the token was on its way replaced or removed this map.
    if (current !== this.generation) return;
    this.status(current, false);
    // Tiles that failed while Home Assistant was away load again with the new token.
    map.getSource<RasterTileSource>("base")?.setTiles([tiles()]);
  }

  private async renew(hass: Hass, current: number) {
    const data = await hass.callWS<{ token: string }>({ type: "map_tiles/access_token" });
    if (current === this.generation) this.token = data.token;
  }

  private background(map: MapLibre) {
    const { satellite_tile_url: tiles, satellite_attribution: attribution, show_zones } = this.config;
    if (tiles) {
      map.addSource("satellite", { type: "raster", tiles: [tiles], tileSize: 256, attribution });
      map.addLayer({ id: "imagery", type: "raster", source: "satellite", layout: { visibility: "none" } });
    }
    if (show_zones) {
      map.addSource("zones", { type: "geojson", data: zones(this.selection.states, this.areas) });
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
  }

  private paths(map: MapLibre) {
    map.addSource("routes", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addSource("positions", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    map.addLayer({
      id: "heat",
      source: "positions",
      type: "heatmap",
      layout: { visibility: "none" },
      paint: {
        "heatmap-weight": ["get", "weight"],
        "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 8, 8, 16, 24],
        "heatmap-opacity": 0.75,
      },
    });
    const width = this.config.line_width ?? 6;
    map.addLayer({
      id: "casing",
      source: "routes",
      type: "line",
      filter: ["==", ["geometry-type"], "LineString"],
      paint: { "line-color": "white", "line-width": width + 3, "line-opacity": ["get", "opacity"] },
      layout: { "line-join": "round", "line-cap": "round" },
    });
    map.addLayer({
      id: "paths",
      source: "routes",
      type: "line",
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["!", ["get", "sparse"]]],
      paint: { "line-color": ["get", "color"], "line-width": width, "line-opacity": ["get", "opacity"] },
      layout: { "line-join": "round", "line-cap": "round" },
    });
    // Few GPS points mean the drawn line guesses where the tracker went, so it is dashed.
    map.addLayer({
      id: "sparse",
      source: "routes",
      type: "line",
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["get", "sparse"]],
      paint: {
        "line-color": ["get", "color"],
        "line-width": width,
        "line-opacity": ["get", "opacity"],
        "line-dasharray": [1, 1.5],
      },
      layout: { "line-join": "round" },
    });
    map.addLayer({
      id: "stops",
      source: "routes",
      type: "circle",
      filter: ["==", ["geometry-type"], "Point"],
      paint: {
        "circle-color": ["get", "color"],
        "circle-radius": 9,
        "circle-opacity": ["get", "opacity"],
        "circle-stroke-opacity": ["get", "opacity"],
        "circle-stroke-width": 2,
        "circle-stroke-color": "white",
      },
    });
    map.addLayer({
      id: "centers",
      source: "routes",
      type: "circle",
      filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": "white", "circle-radius": 3.5, "circle-opacity": ["get", "opacity"] },
    });
    const recorded = ["all", ["has", "scale"], ["get", "shown"]] as ExpressionSpecification;
    map.addLayer({
      id: "accuracy",
      source: "positions",
      type: "circle",
      // An accuracy of 0 means the tracker did not report one, so the point gets no circle.
      filter: ["all", recorded, [">", ["get", "scale"], 0]],
      layout: { visibility: "none" },
      paint: {
        "circle-radius": [
          "interpolate",
          ["exponential", 2],
          ["zoom"],
          0,
          ["get", "scale"],
          24,
          ["*", ["get", "scale"], 2 ** 24],
        ],
        "circle-color": ["get", "color"],
        "circle-opacity": 0.12,
        "circle-stroke-color": ["get", "color"],
        "circle-stroke-opacity": 0.4,
        "circle-stroke-width": 1,
        "circle-pitch-alignment": "map",
      },
    });
    map.addLayer({
      id: "fixes",
      source: "positions",
      type: "circle",
      filter: recorded,
      layout: { visibility: "none" },
      paint: {
        "circle-radius": 3,
        "circle-color": "white",
        "circle-stroke-color": ["get", "color"],
        "circle-stroke-width": 1.5,
      },
    });
    if (this.config.show_direction !== false) {
      const arrow = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++)
          if (Math.abs(x - 11 + Math.abs(y - 8)) < 2) arrow.fill(255, (y * 16 + x) * 4, (y * 16 + x + 1) * 4);
      map.addImage("arrow", { width: 16, height: 16, data: arrow });
      map.addLayer({
        id: "directions",
        paint: { "icon-opacity": ["get", "opacity"] },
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
    }
  }

  // Routes are a few pixels wide, so a tap anywhere near one selects it; stops win over the routes under them.
  private pick(map: MapLibre) {
    const layers = ["stops", "paths", "sparse"];
    // A trip the timeline hides has no row to select.
    const near = ({ x, y }: { x: number; y: number }) =>
      map.queryRenderedFeatures(
        [
          [x - 12, y - 12],
          [x + 12, y + 12],
        ],
        { layers: this.config.hide_moving ? ["stops"] : layers },
      );
    map.on("click", ({ point }) => {
      const found = near(point);
      if (!found.length) return;
      const layer = Math.min(...found.map((feature) => layers.indexOf(feature.layer.id)));
      // Overlapping routes are told apart by how close each runs to the tap, then by their order in the timeline.
      const ranked = found
        .filter((feature) => layers.indexOf(feature.layer.id) === layer)
        .map((feature) => ({
          index: feature.properties.index as number,
          gap: Math.round(reach(map, feature.geometry, point)),
        }))
        .sort((left, right) => left.gap - right.gap || left.index - right.index);
      const closest = ranked
        .filter(({ gap }) => gap <= ranked[0].gap + 2)
        .map(({ index }) => this.selection.rows[index]);
      // Tapping the same spot again steps to the next route under it.
      const current = closest.findIndex((row) => row.segment === this.selection.highlight?.segment);
      this.dispatchEvent(new CustomEvent<Row>("select", { detail: closest[(current + 1) % closest.length] }));
    });
    map.on("mousemove", ({ point }) => {
      map.getCanvas().style.cursor = near(point).length ? "pointer" : "";
    });
  }

  private status(current: number, failed: boolean) {
    if (current !== this.generation) return;
    this.error = failed;
    this.requestUpdate();
  }

  toggle(layers: Layers) {
    this.layers = layers;
    if (!this.ready || !this.map) return;
    const visibility = (shown: boolean) => (shown ? "visible" : "none");
    if (this.map.getLayer("imagery")) {
      this.map.setLayoutProperty("imagery", "visibility", visibility(layers.satellite));
      this.map.setLayoutProperty("base", "visibility", visibility(!layers.satellite));
    }
    this.map.setLayoutProperty("heat", "visibility", visibility(layers.heatmap));
    for (const id of ["accuracy", "fixes"]) this.map.setLayoutProperty(id, "visibility", visibility(layers.points));
    this.spread();
  }

  // Both layers read every recorded position of the range, so build them only while one of them is on.
  private spread() {
    const { heatmap, points } = this.layers;
    const { rows, highlight } = this.selection;
    const features: FeatureCollection["features"] = [];
    const shown = heatmap || points ? rows : [];
    // Midnight splits a stay into two rows, which weigh as the one stay they are.
    const tracks = Map.groupBy(shown, ({ entity }) => entity);
    for (const visit of [...tracks.values()].flatMap((track) =>
      stays(track.map(({ segment }) => segment).sort((left, right) => left.start - right.start)),
    ))
      features.push({
        type: "Feature",
        properties: { weight: dwell(visit.end - visit.start) },
        geometry: { type: "Point", coordinates: visit.center },
      });
    for (const row of shown) {
      const { segment } = row;
      if ("center" in segment) continue;
      // A backend older than the card sends no times, so its positions share the trip's duration evenly.
      const even = (segment.end - segment.start) / segment.path.length;
      // A ride in a car that has its own tracker is already on the heatmap through the car.
      const shared = rows.some((other) => linked(row, other));
      segment.path.forEach((position, index) => {
        // Pixels per meter of accuracy at zoom 0; MapLibre scales it by 2 for each zoom level.
        // A backend older than the card sends no accuracy, which reads as unknown.
        const accuracy = segment.accuracy?.[index] ?? 0;
        const scale = (accuracy * 512) / (40075016.686 * Math.cos((position[1] * Math.PI) / 180));
        features.push({
          type: "Feature",
          properties: {
            weight: shared ? 0 : dwell(segment.times?.[index] ?? even),
            scale,
            color: row.color,
            shown: !highlight || segment === highlight.segment,
          },
          geometry: { type: "Point", coordinates: position },
        });
      });
    }
    void this.map?.getSource<GeoJSONSource>("positions")?.setData({ type: "FeatureCollection", features });
  }

  // Folding the timeline panel over the map changes the visible area without resizing the map.
  relayout() {
    if (!this.map) return;
    this.map.resize();
    // Center the gesture hint on the part of the map the timeline panel leaves visible.
    const { left, right } = this.insets();
    this.style.setProperty("--covered-left", `${String(left)}px`);
    this.style.setProperty("--covered-right", `${String(right)}px`);
    // Without auto fit, still fit once a map that started hidden or unsized gets its size.
    if (this.ready && (this.follows() || !this.fitted)) this.fit();
  }

  // Start following the data again, as when another day or range is shown.
  followData() {
    this.moved = false;
  }

  private follows() {
    return this.config.auto_fit !== false && !this.moved;
  }

  draw(selection: Selection, force: boolean) {
    const initial = !this.selection.rows.length;
    if (force) this.moved = false;
    const previous = this.selection.states;
    this.selection = selection;
    const map = this.map;
    if (!this.ready || !map) return;
    if (this.config.show_zones && !sameZones(previous, selection.states)) {
      this.areas = [];
      void map.getSource<GeoJSONSource>("zones")?.setData(zones(selection.states, this.areas));
    }
    const { rows, highlight, markers } = selection;
    this.markers.splice(markers.length).forEach((marker) => marker.remove());
    markers.forEach(({ name, color, position }, index) => {
      const element = this.markers[index]?.getElement() ?? document.createElement("div");
      element.classList.add("person");
      element.style.backgroundColor = color;
      element.title = name;
      element.textContent = name.slice(0, 1);
      if (this.markers[index]) this.markers[index].setLngLat(position);
      else this.markers.push(new maplibre.Marker({ element }).setLngLat(position).addTo(map));
    });
    const project = longitudeWindow();
    const shown = (row: Row) => !highlight || row.segment === highlight.segment || linked(highlight, row);
    const data: FeatureCollection = {
      type: "FeatureCollection",
      features: rows
        .map((row, index) => ({ row, index }))
        .filter(({ row }) => !highlight || !this.config.hide_unselected_on_map || shown(row))
        .map(({ row, index }) => ({
          type: "Feature",
          properties: {
            index,
            color: row.color,
            sparse: "path" in row.segment && row.segment.sparse === true,
            opacity: shown(row) ? 1 : 0.22,
          },
          geometry:
            "center" in row.segment
              ? { type: "Point", coordinates: project(row.segment.center) }
              : { type: "LineString", coordinates: row.segment.path.map(project) },
        })),
    };
    void map.getSource<GeoJSONSource>("routes")?.setData(data);
    this.spread();
    if ((initial && !this.moved) || force || this.follows()) this.fit();
  }

  private fit() {
    const { highlight, markers } = this.selection;
    const rows = highlight
      ? this.selection.rows.filter((row) => row.segment === highlight.segment || linked(highlight, row))
      : this.selection.rows;
    const bounds = new maplibre.LngLatBounds();
    const project = longitudeWindow();
    for (const marker of markers) bounds.extend(project(marker.position));
    if (!markers.length || this.config.default_fit !== "current_location")
      for (const { segment } of rows)
        for (const point of "center" in segment ? [segment.center] : segment.path) bounds.extend(project(point));
    if (this.config.fit_zones && !highlight) for (const point of this.areas) bounds.extend(project(point));
    if (bounds.isEmpty()) return;
    const { clientWidth, clientHeight } = this.renderRoot.querySelectorAll<HTMLElement>("#map")[0];
    const { left, right } = this.insets();
    const [top, bottom] = room(46, 54, clientHeight);
    const [start, end] = room(left, right, clientWidth);
    this.map?.fitBounds(bounds, {
      padding: { top, bottom, left: start, right: end },
      maxZoom: this.config.default_zoom ?? 16,
      duration: 0,
    });
    this.fitted = clientWidth > 0 && clientHeight > 0;
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.stop();
  }

  private stop() {
    this.generation++;
    this.ready = false;
    this.toggleAttribute("ready", false);
    this.fitted = false;
    this.selection = { rows: [], markers: [], states: {} };
    this.markers.splice(0).forEach((marker) => marker.remove());
    this.areas = [];
    this.error = false;
    this.requestUpdate();
    this.resize?.disconnect();
    window.clearInterval(this.refresh);
    this.map?.remove();
    this.map = undefined;
  }
}
customElements.define("route-timeline-map", RouteMap);

function tiles() {
  return location.origin + "/api/map_tiles/raster/{z}/{x}/{y}.png";
}

// The distance in pixels from a tap to a stop or to the nearest part of a route.
function reach(map: MapLibre, geometry: Geometry, { x, y }: { x: number; y: number }) {
  const lines =
    geometry.type === "LineString"
      ? [geometry.coordinates]
      : geometry.type === "MultiLineString"
        ? geometry.coordinates
        : [[(geometry as GeoPoint).coordinates]];
  return Math.min(
    ...lines.flatMap((line) => {
      const points = line.map((position) => map.project(position as [number, number]));
      return points.map((start, index) => {
        const end = points[index + 1] ?? start;
        const [dx, dy] = [end.x - start.x, end.y - start.y];
        const length = dx * dx + dy * dy;
        const along = length ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / length)) : 0;
        return Math.hypot(x - start.x - along * dx, y - start.y - along * dy);
      });
    }),
  );
}

// Weigh a position by the time it stands for, on a log scale so a night at home does not drown out everything else.
function dwell(seconds: number) {
  return Math.log2(1 + seconds / 600);
}

// A person's trip in a car is drawn with the car's denser track of the same drive.
function linked(selected: Row, row: Row) {
  const { segment } = selected;
  if (!("path" in segment) || !("path" in row.segment) || row.entity !== segment.vehicle) return false;
  return row.segment.start < segment.end && segment.start < row.segment.end;
}

// MapLibre skips fitBounds when the padding leaves no room, so shrink the padding instead of losing the fit.
function room(near: number, far: number, size: number) {
  const minimum = 32;
  if (!size || near + far <= size - minimum) return [near, far];
  const scale = Math.max(size - minimum, 0) / (near + far);
  return [near * scale, far * scale];
}

// Keep routes across the date line in the same copy of the world.
function longitudeWindow() {
  let anchor: number | undefined;
  return ([longitude, latitude]: Position): Position => {
    anchor = longitude + 360 * Math.round(((anchor ?? longitude) - longitude) / 360);
    return [anchor, latitude];
  };
}

// Home Assistant keeps a state object while it is unchanged, so identity tells whether a zone changed.
function sameZones(before: Hass["states"], after: Hass["states"]) {
  if (before === after) return true;
  const ids = [...Object.keys(before), ...Object.keys(after)].filter((id) => id.startsWith("zone."));
  return ids.every((id) => before[id] === after[id]);
}

function zones(states: Hass["states"], areas: Position[]): FeatureCollection {
  const result: FeatureCollection = { type: "FeatureCollection", features: [] };
  for (const [entity, state] of Object.entries(states)) {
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
    areas.push([longitude - width, latitude - degrees], [longitude + width, latitude + degrees]);
    result.features.push({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [ring] } });
  }
  return result;
}

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-map": RouteMap;
  }
}
