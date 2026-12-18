import "../src/card";

import { featureFilter, type FilterSpecification } from "@maplibre/maplibre-gl-style-spec";
import { mdiCar, mdiWalk } from "@mdi/js";
import type { FeatureCollection, Geometry } from "geojson";
import { html } from "lit";
import type * as MapLibre from "maplibre-gl";
import type { MapOptions } from "maplibre-gl";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import type { Config } from "../src/editor";
import { badge, extend, line } from "../src/extensions";
import { dates, type Hass } from "../src/history";
import type { Distances, MonthPicker } from "../src/month";
import { meters } from "../src/visits";

// The map loads MapLibre on demand. Loading it up front keeps each test's map start as quick as before.
await import("../src/maplibre");

const map = vi.hoisted(() => ({
  marker: vi.fn<(element: HTMLElement) => void>(),
  clearMarker: vi.fn(),
  load: vi.fn<() => void>(),
  options: vi.fn<(options: MapOptions) => void>(),
  data: vi.fn<(data: FeatureCollection) => void>(),
  positions: vi.fn<(data: FeatureCollection) => void>(),
  fit: vi.fn<(bounds: MapLibre.LngLatBounds, options: MapLibre.FitBoundsOptions) => void>(),
  source: vi.fn(),
  layout: vi.fn(),
  remove: vi.fn(),
  layer: vi.fn<(layer: { id: string; filter?: unknown }) => void>(),
  resize: vi.fn(),
  tiles: vi.fn<(tiles: string[]) => void>(),
  observe: vi.fn<(callback: ResizeObserverCallback) => void>(),
  gestures: vi.fn<(enabled: boolean) => void>(),
  handlers: new Map<string, (event: { point?: { x: number; y: number }; originalEvent?: Event }) => void>(),
  query: vi.fn<
    (
      box: unknown,
      options: { layers: string[] },
    ) => { layer: { id: string }; properties: Record<string, unknown>; geometry: Geometry }[]
  >(() => []),
  canvas: document.createElement("canvas"),
}));
const gpx = vi.hoisted(() =>
  vi.fn<(data: FeatureCollection, options: unknown) => Document>(() =>
    new DOMParser().parseFromString("<gpx/>", "application/xml"),
  ),
);
vi.mock("@dwayneparton/geojson-to-gpx", () => ({ default: gpx }));
vi.mock("maplibre-gl", async (original) => {
  const { LngLatBounds } = await original<typeof MapLibre>();
  return {
    LngLatBounds,
    setWorkerUrl: vi.fn(),
    NavigationControl: vi.fn(),
    ScaleControl: vi.fn(),
    Marker: class {
      constructor(private readonly options: { element: HTMLElement }) {
        map.marker(options.element);
      }
      getElement() {
        return this.options.element;
      }
      setLngLat = vi.fn().mockReturnThis();
      addTo = vi.fn().mockReturnThis();
      remove = map.clearMarker;
    },
    Map: class {
      constructor(options: MapOptions) {
        map.options(options);
      }
      addControl = vi.fn();
      addLayer = map.layer;
      addImage = vi.fn();
      resize = map.resize;
      addSource = map.source;
      getSource = (id: string) => ({ setData: id === "positions" ? map.positions : map.data, setTiles: map.tiles });
      getCenter = () => ({ lng: 5, lat: 6 });
      getZoom = () => 14;
      getBearing = () => 30;
      getPitch = () => 10;
      fitBounds = map.fit;
      remove = map.remove;
      getLayer = () => map.source.mock.calls.some(([id]) => id === "satellite");
      setLayoutProperty = map.layout;
      cooperativeGestures = {
        enable: () => {
          map.gestures(true);
        },
        disable: () => {
          map.gestures(false);
        },
      };
      queryRenderedFeatures = map.query;
      project = ([x, y]: [number, number]) => ({ x, y });
      getCanvas = () => map.canvas;
      on(event: string, callback: () => void) {
        if (event === "load") map.load.mockImplementation(callback);
        else map.handlers.set(event, callback);
      }
    },
  };
});

afterEach(() => {
  document.documentElement.dir = "";
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  map.handlers.clear();
  map.query.mockReturnValue([]);
  localStorage.clear();
});

const layersKey = 'route-timeline-layers:["",null]';

function setup() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        map.observe(callback);
        callback([], this);
      }
      observe = vi.fn();
      disconnect = vi.fn();
      unobserve = vi.fn();
    },
  );
  const card = document.createElement("route-timeline-card");
  const unsubscribe = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const subscribeMessage = vi.fn<Hass["connection"]["subscribeMessage"]>().mockResolvedValue(unsubscribe);
  const callWS = vi.fn<Hass["callWS"]>();
  // Most tests run against a backend from before bounds, which keeps their own answers in order.
  const bounds = vi.fn<Hass["callWS"]>().mockRejectedValue({ code: "unknown_command", message: "Unknown command." });
  // Like the integration, answer a range from the same per-day results.
  const requests = vi.fn((request: Parameters<Hass["callWS"]>[0]) => {
    if (request.type === "route_timeline/bounds") return bounds(request);
    if (request.type !== "route_timeline/days") return callWS(request);
    const days = dates(
      String(request.end),
      (Date.parse(String(request.end)) - Date.parse(String(request.start))) / 864e5 + 1,
    );
    return Promise.all(days.map((date) => callWS({ type: "route_timeline/day", date }))).then((results) =>
      Object.fromEntries(days.map((date, index) => [date, results[index]])),
    );
  });
  const hass: Hass = {
    connected: true,
    config: { time_zone: "UTC", unit_system: { length: "km" }, components: ["route_timeline"] },
    states: {
      "person.example": { attributes: { friendly_name: "Sam" } },
      "zone.removed": undefined,
      "zone.a": { attributes: { latitude: 1, longitude: 1, radius: 10 } },
    },
    connection: { subscribeMessage },
    callWS: requests as Hass["callWS"],
  };
  card.hass = hass;
  document.body.append(card);
  return { card, hass, unsubscribe, subscribeMessage, callWS, requests, bounds };
}

function find(root: ParentNode, selector: string) {
  const found = root.querySelector(selector);
  if (!found) throw new Error("Missing " + selector);
  return found;
}

function picker(card: HTMLElement & { renderRoot: Element | DocumentFragment }) {
  const found: MonthPicker | null = card.renderRoot.querySelector("route-timeline-month");
  if (!found) throw new Error("Missing month picker");
  return found;
}

function choose(card: HTMLElement & { renderRoot: Element | DocumentFragment }, date: string) {
  picker(card).dispatchEvent(new CustomEvent("select", { detail: date }));
}

// Picks a span from the calendar's footer, or for "1" the shown end day from its grid.
async function preset(card: HTMLElement & { renderRoot: Element | DocumentFragment }, value: string) {
  const month = picker(card);
  if (!month.renderRoot.querySelector('[role="dialog"]')) {
    find(month.renderRoot, ".trigger").dispatchEvent(new MouseEvent("click"));
    await month.updateComplete;
  }
  if (value === "1") month.dispatchEvent(new CustomEvent("select", { detail: month.value }));
  else (find(month.renderRoot, `.presets button[value="${value}"]`) as HTMLButtonElement).click();
  await month.updateComplete;
}

// The days the card read, leaving out what the calendar asks for its marks.
function days({ mock }: ReturnType<typeof setup>["callWS"]) {
  const { calls } = mock;
  return calls.flatMap(([request]) => (request.type === "route_timeline/day" ? [request.date] : []));
}

// The start and end fields of a range, inside the calendar.
async function fields(card: HTMLElement & { renderRoot: Element | DocumentFragment }) {
  const month = picker(card);
  if (!month.renderRoot.querySelector('[role="dialog"]')) {
    find(month.renderRoot, ".trigger").dispatchEvent(new MouseEvent("click"));
    await month.updateComplete;
  }
  // A preset range shows its fields once Custom is picked.
  if (!month.renderRoot.querySelector(".fields")) {
    (find(month.renderRoot, '.presets [value="custom"]') as HTMLButtonElement).click();
    await month.updateComplete;
  }
  return [...month.renderRoot.querySelectorAll<HTMLInputElement>(".fields input")];
}

const trip = {
  start: 10,
  end: 20,
  path: [
    [1, 1],
    [1, 2],
  ],
  times: [0, 10],
  accuracy: [5, 20],
  distance_m: 1000,
  activity: null,
};
const stop = { start: 20, end: 320, center: [1, 2], zone: null, place: null };

it("renders tracks, maps a selection and switches imagery", async () => {
  const { card, hass, callWS, subscribeMessage, unsubscribe } = setup();
  await card.updateComplete;
  expect(card.renderRoot.textContent).toContain("Waiting for Home Assistant");
  callWS
    .mockResolvedValueOnce({ token: "example" })
    .mockResolvedValue({ "person.example": [trip, stop], "device_tracker.other": [{ ...stop, zone: "Museum" }] });
  card.setConfig({
    days: 2,
    show_zones: true,
    satellite_tile_url: "https://example.test/{z}/{x}/{y}",
    reverse_timeline_order: true,
  });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(6);
  });
  card.hass = hass;
  expect(subscribeMessage).toHaveBeenCalledTimes(1);
  map.load();
  const transform = map.options.mock.calls[0][0].transformRequest;
  const url = location.origin + "/api/map_tiles/raster/0/0/0.png";
  expect(transform?.(url)).toEqual({ url, headers: { "X-Map-Tiles-Token": "example" } });
  expect(transform?.("https://example.test/")).toEqual({ url: "https://example.test/" });
  expect(map.source.mock.calls.find(([id]) => id === "zones")?.[1]).toMatchObject({
    data: { features: [{ geometry: { type: "Polygon" } }] },
  });
  expect(map.data.mock.calls.at(-1)?.[0]).toHaveProperty("features.2.geometry", {
    type: "LineString",
    coordinates: trip.path,
  });
  const root = card.renderRoot;
  root.querySelector<HTMLButtonElement>(".options button")?.click();
  await card.updateComplete;
  root.querySelector<HTMLButtonElement>("#options button")?.click();
  expect(map.layout).toHaveBeenCalledWith("imagery", "visibility", "visible");
  root.querySelectorAll<HTMLButtonElement>("nav button")[2].click();
  await card.updateComplete;
  expect(root.querySelectorAll(".row")).toHaveLength(2);
  expect(root.querySelector("section")?.textContent).not.toContain("Sam");
  const before = map.fit.mock.calls.length;
  root.querySelectorAll<HTMLButtonElement>(".row")[0].click();
  expect(map.fit).toHaveBeenCalledTimes(before + 1);
  root.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.click();
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(5);
  });
  root.querySelector<HTMLButtonElement>('[aria-label="Next day"]')?.click();
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(7);
  });
  const change = subscribeMessage.mock.calls[0][0];
  change("1900-01-01");
  expect(callWS).toHaveBeenCalledTimes(7);
  change("*");
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(9);
  });
  card.remove();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(map.remove).toHaveBeenCalledOnce();
});

it("retains recorded names when place lookup fails", async () => {
  const { card, callWS } = setup();
  callWS.mockImplementation(({ type, latitude }) => {
    if (type === "map_tiles/access_token") return Promise.reject(new Error("Offline"));
    if (type === "google_places/nearby")
      return latitude === 2 ? Promise.resolve({ name: "Gallery" }) : Promise.reject(new Error("Missing"));
    return Promise.resolve({ "person.example": [{ ...stop, center: [1, 3], place: "Park" }, stop, trip] });
  });
  card.setConfig({
    google_places: true,
    entities: [{ entity: "person.example", name: "Alex", color: "red" }, { entity: "person.missing" }],
  });
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Gallery");
  });
  expect(card.renderRoot.textContent).toContain("Park");
  expect(card.renderRoot.textContent).toContain("Alex");
  expect(callWS).toHaveBeenCalledTimes(4);
  expect(card.renderRoot.querySelectorAll("route-timeline-map")[0].renderRoot.textContent).toContain("Map unavailable");
});

it("looks stops up again once Google Places loads", async () => {
  const { card, hass, callWS } = setup();
  const nearby = vi
    .fn<() => Promise<unknown>>()
    .mockRejectedValueOnce({ code: "not_loaded", message: "Google Places is not set up" })
    .mockResolvedValue({ name: "Gallery" });
  callWS.mockImplementation(({ type }) => {
    if (type === "map_tiles/access_token") return Promise.resolve({ token: "demo" });
    if (type === "google_places/nearby") return nearby();
    return Promise.resolve({ "person.example": [{ ...stop, center: [1, 3] }] });
  });
  card.setConfig({ google_places: true });
  await vi.waitFor(() => {
    expect(nearby).toHaveBeenCalledOnce();
  });
  const loading = (components: string[]) => ({ ...hass, config: { ...hass.config, components } });
  card.hass = loading(["route_timeline"]);
  card.hass = loading(["route_timeline", "google_places"]);
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Gallery");
  });
  card.hass = loading(["route_timeline", "google_places", "zone"]);
  expect(nearby).toHaveBeenCalledTimes(2);
});

it.each([
  ["on", { google_places: true }, ["Google Places is not set up, so stops outside zones get no place names."]],
  ["off", {}, []],
])("notes a missing Google Places integration with the option %s", async (_, config, notices) => {
  const { card, hass, callWS } = setup();
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(type === "map_tiles/access_token" ? { token: "demo" } : { "person.example": [stop] }),
  );
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Sam");
  });
  const shown = () => [...card.renderRoot.querySelectorAll(".notice")].map((notice) => notice.textContent);
  const before = shown();
  card.hass = { ...hass, config: { ...hass.config, components: ["route_timeline", "google_places"] } };
  await card.updateComplete;
  expect([before, shown()]).toEqual([notices, []]);
});

it("shows empty dates and errors", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "example" }).mockResolvedValueOnce({}).mockRejectedValue(new Error("Offline"));
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("No trips or stops");
  });
  map.load();
  expect(map.fit).not.toHaveBeenCalled();
  expect(callWS).toHaveBeenCalledTimes(2);
  choose(card, "2025-01-02");
  const alert = await vi.waitFor(() => find(card.renderRoot, '[role="alert"]'));
  expect(alert.querySelector("span")?.textContent).toBe("Unable to load Thu, Jan 2, 2025");
  callWS.mockResolvedValue({ "person.example": [stop] });
  (find(alert, "button") as HTMLButtonElement).click();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
});

it("blocks tomorrow in the Home Assistant time zone even when UTC is a day ahead", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-03-10T03:59:30Z"));
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, config: { ...hass.config, time_zone: "America/New_York" } };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  const root = card.renderRoot;
  const date = picker(card);
  const next = root.querySelectorAll<HTMLButtonElement>('[aria-label="Next day"]')[0];
  expect(date.value).toBe("2025-03-09");
  expect(date.max).toBe("2025-03-09");
  expect(next.disabled).toBe(true);
  next.click();
  expect(callWS.mock.calls.slice(1)).toEqual([[{ type: "route_timeline/day", date: "2025-03-09" }]]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(date.max).toBe("2025-03-10");
  expect(callWS.mock.calls.at(-1)?.[0].date).toBe("2025-03-10");
});

it("changes the range across leap day and reuses the days already loaded", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2024-03-02T12:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.demo": [trip] });
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  const root = card.renderRoot;
  await preset(card, "custom");
  await vi.advanceTimersByTimeAsync(0);
  const [start, end] = await fields(card);
  expect(start.min).toBe("2024-02-02");
  expect(start.max).toBe("2024-03-01");
  expect(end.max).toBe("2024-03-02");
  start.value = "2024-02-01";
  start.dispatchEvent(new Event("blur"));
  expect(start.value).toBe("2024-03-01");
  start.value = "2024-02-28";
  start.dispatchEvent(new Event("blur"));
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelectorAll(".row")).toHaveLength(4);
  end.value = "2024-03-01";
  end.dispatchEvent(new Event("blur"));
  await vi.advanceTimersByTimeAsync(0);
  expect([...root.querySelectorAll("time[datetime]")].map((item) => item.getAttribute("datetime"))).toEqual([
    "2024-02-28",
    "2024-02-29",
    "2024-03-01",
  ]);
  await preset(card, "1");
  await vi.advanceTimersByTimeAsync(0);
  expect([picker(card).start, picker(card).value]).toEqual(["2024-03-01", "2024-03-01"]);
  expect(root.querySelectorAll(".row")).toHaveLength(1);
  expect(days(callWS)).toEqual(["2024-03-02", "2024-03-01", "2024-02-29", "2024-02-28"]);
});

it("reuses the outstanding request for today when opening range mode", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-01-01T12:00Z"));
  const { card, callWS } = setup();
  const today = Promise.withResolvers<unknown>();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockReturnValueOnce(today.promise).mockResolvedValue({});
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  expect(card.renderRoot.querySelector('[role="status"]')?.textContent).toContain("Loading history");
  await preset(card, "custom");
  today.resolve({ "person.demo": [trip] });
  await vi.advanceTimersByTimeAsync(0);
  expect(card.renderRoot.querySelectorAll("details")).toHaveLength(2);
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  expect(days(callWS)).toEqual(["2025-01-01", "2024-12-31"]);
});

it("keeps a queued refresh for a date that remains in the range", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-01-01T12:00Z"));
  const { card, callWS, subscribeMessage } = setup();
  const today = Promise.withResolvers<unknown>();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockReturnValueOnce(today.promise)
    .mockResolvedValue({
      "person.example": [stop],
    });
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  subscribeMessage.mock.calls[0][0]("2025-01-01");
  await preset(card, "custom");
  today.resolve({});
  await vi.advanceTimersByTimeAsync(0);
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  expect(days(callWS)).toEqual(["2025-01-01", "2025-01-01", "2024-12-31"]);
});

it("batches live reports for the shown day into one reload", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-01-01T12:00Z"));
  const { card, callWS, subscribeMessage } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [stop] });
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  const change = subscribeMessage.mock.calls[0][0];
  change("2025-01-01");
  change("2025-01-01");
  change("2025-01-01");
  await vi.advanceTimersByTimeAsync(4999);
  const early = callWS.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1);
  expect([early, callWS.mock.calls.length]).toEqual([2, 3]);
  change("2025-01-01");
  card.remove();
  await vi.advanceTimersByTimeAsync(5000);
  expect(callWS).toHaveBeenCalledTimes(3);
});

it("keeps range navigation inside the history API's supported years", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.setConfig({ days: 2 });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("details")).toHaveLength(2);
  });
  const [start, end] = await fields(card);
  end.value = "0002-01-02";
  end.dispatchEvent(new Event("blur"));
  await card.updateComplete;
  expect(start.min).toBe("0002-01-01");
  expect(start.value).toBe(start.min);
  expect(card.renderRoot.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.disabled).toBe(true);
});

it("ignores a subscription that fails after a newer one replaced it", async () => {
  vi.useFakeTimers();
  const { card, hass, callWS, subscribeMessage } = setup();
  const stale = Promise.withResolvers<() => Promise<void>>();
  subscribeMessage.mockReturnValueOnce(stale.promise);
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(type === "route_timeline/day" ? { "person.example": [trip] } : { token: "demo" }),
  );
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(0);
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.advanceTimersByTimeAsync(0);
  stale.reject({ code: 3, message: "Connection lost" });
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribeMessage).toHaveBeenCalledTimes(2);
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
});

it("reports missing permissions", async () => {
  const { card, callWS, subscribeMessage } = setup();
  callWS.mockResolvedValue({ token: "example" });
  subscribeMessage.mockRejectedValue(new Error("Denied"));
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("administrator access");
  });
});

it("validates the range and forwards visual editor updates", async () => {
  const Card = customElements.get("route-timeline-card") as CustomElementConstructor & {
    getStubConfig(): Config;
    getConfigElement(): HTMLElementTagNameMap["route-timeline-editor"];
  };
  expect(Card.getStubConfig()).toEqual({ days: 1 });
  const { card, hass } = setup();
  expect(() => {
    card.setConfig({ days: 31 });
  }).toThrow("Choose 1 to 30 days");
  const editor = Card.getConfigElement();
  editor.setConfig({ days: 7 });
  document.body.append(editor);
  await editor.updateComplete;
  const change = vi.fn<(event: Event) => void>();
  editor.addEventListener("config-changed", change);
  const form = editor.renderRoot.querySelectorAll<
    HTMLElement & { computeLabel: (item: { label: string }) => string; schema: { name?: string }[]; data: Config }
  >("ha-form")[0];
  expect(form.computeLabel({ label: "Tracks" })).toBe("Tracks");
  form.dispatchEvent(new CustomEvent("value-changed", { detail: { value: { show_zones: true } } }));
  expect(change.mock.calls[0][0]).toMatchObject({ detail: { config: { days: 7, show_zones: true } } });
  const names = (schema: { name?: string; schema?: unknown[] }[]): string[] =>
    schema.flatMap((item) => [item.name ?? "", ...names((item.schema ?? []) as typeof schema)]);
  const fields = () => names(form.schema);
  expect(fields()).not.toContain("immich");
  editor.hass = { ...hass, config: { ...hass.config, components: ["immich"] } };
  await editor.updateComplete;
  expect(fields()).toEqual(expect.arrayContaining(["immich", "immich_url"]));
  expect(form.data.immich).toBe(true);
  // The dashboard sets what every viewer starts with, in the groups the card's own settings use, and everything starts
  // on, so existing cards look the same.
  const group = (title: string) =>
    (
      form.schema.find((item) => (item as { title?: string }).title === title) as {
        schema: { name: string; label: string }[];
      }
    ).schema.map(({ name, label }) => [name, label, form.data[name as keyof Config]]);
  expect(group("List")).toEqual([
    ["summary", "Summary", undefined],
    ["show_visits", "Visit info", true],
    ["show_rides", "Car and riders", true],
    ["show_energy", "Energy and battery", true],
    ["immich", "Immich photos", true],
    ["show_save_zone", "Save as zone", true],
  ]);
  expect(group("Map").slice(-4)).toEqual([
    ["show_zones", "Zones", undefined],
    ["hide_current_location", "Hide · Location", undefined],
    ["show_heatmap", "Heatmap", true],
    ["show_points", "GPS points", true],
  ]);
  // Moving a field into a group leaves no copy behind.
  expect(new Set(fields()).size).toBe(fields().filter(Boolean).length + 1);
  expect(form.schema.find((item) => item.name === "show_export")).toMatchObject({ label: "Export" });
  expect(form.data.show_export).toBe(true);
  editor.setConfig({ show_export: false });
  await editor.updateComplete;
  expect([form.data.show_export, form.data.show_points]).toEqual([false, true]);
});

it("drops queued days and ignores failures for a previous date", async () => {
  const { card, callWS, subscribeMessage } = setup();
  const pending = Promise.withResolvers<unknown>();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockReturnValueOnce(pending.promise).mockResolvedValue({});
  card.setConfig({ days: 2 });
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(3);
  });
  subscribeMessage.mock.calls[0][0]("*");
  const date = (await fields(card))[1];
  date.value = "2020-02-15";
  date.dispatchEvent(new Event("blur"));
  pending.reject(new Error("Offline"));
  await vi.waitFor(() => {
    expect(days(callWS).slice(2)).toEqual(["2020-02-15", "2020-02-14"]);
  });
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
});

it("uses the date chosen while subscribing and stops on removal", async () => {
  const { card, callWS, subscribeMessage, unsubscribe } = setup();
  const subscribing = Promise.withResolvers<() => Promise<void>>();
  const reading = Promise.withResolvers<unknown>();
  subscribeMessage.mockReturnValueOnce(subscribing.promise);
  callWS.mockResolvedValueOnce({ token: "demo" }).mockReturnValueOnce(reading.promise);
  card.setConfig({ days: 4 });
  card.setConfig({ days: 1 });
  await vi.waitFor(() => {
    expect(subscribeMessage).toHaveBeenCalledTimes(1);
  });
  choose(card, "2020-02-15");
  subscribing.resolve(unsubscribe);
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledWith({ date: "2020-02-15", type: "route_timeline/day" });
  });
  unsubscribe.mockRejectedValueOnce(new Error("Lost connection"));
  card.remove();
  map.load();
  reading.resolve({ "person.example": [trip] });
  await reading.promise;
  subscribeMessage.mock.calls[0][0]("*");
  expect(callWS).toHaveBeenCalledTimes(2);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(map.source).not.toHaveBeenCalled();
  expect(card.renderRoot.querySelector(".row")).toBeNull();
});

it.each(["late", "error"])("discards a %s subscription and map token after disconnect", async (result) => {
  const { card, callWS, subscribeMessage, unsubscribe } = setup();
  const subscribing = Promise.withResolvers<() => Promise<void>>();
  const token = Promise.withResolvers<unknown>();
  subscribeMessage.mockReturnValueOnce(subscribing.promise);
  callWS.mockReturnValueOnce(token.promise);
  card.setConfig({});
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(1);
  });
  card.remove();
  if (result === "late") {
    subscribing.resolve(unsubscribe);
    token.resolve({ token: "late" });
    await vi.waitFor(() => {
      expect(unsubscribe).toHaveBeenCalledOnce();
    });
  } else {
    subscribing.reject(new Error("Disconnected"));
    token.reject(new Error("Disconnected"));
    await Promise.allSettled([token.promise, subscribing.promise]);
  }
  expect(map.options).not.toHaveBeenCalled();
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
});

it("reports a failed tile token refresh", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-03-01T23:30:00Z"));
  const { card, callWS } = setup();
  const token = vi.fn<() => Promise<{ token: string }>>();
  token.mockResolvedValueOnce({ token: "demo" }).mockRejectedValueOnce(new Error("Offline"));
  callWS.mockImplementation(({ type }) => (type === "route_timeline/day" ? Promise.resolve({}) : token()));
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(1200000);
  const view = card.renderRoot.querySelectorAll("route-timeline-map")[0];
  await view.updateComplete;
  expect(view.renderRoot.textContent).toContain("Map unavailable");
  expect(map.resize).toHaveBeenCalledOnce();
  token.mockResolvedValueOnce({ token: "new" });
  await vi.advanceTimersByTimeAsync(1200000);
  expect(callWS).toHaveBeenCalledWith({ type: "route_timeline/day", date: "2025-03-02" });
  expect(view.renderRoot.textContent).not.toContain("Map unavailable");
  const request = Promise.withResolvers<{ token: string }>();
  token.mockReturnValueOnce(request.promise);
  await vi.advanceTimersByTimeAsync(1200000);
  card.remove();
  request.reject(new Error("Late failure"));
  await vi.advanceTimersByTimeAsync(0);
  expect(view.renderRoot.textContent).not.toContain("Map unavailable");
});

it("resubscribes once Home Assistant loads the integration after a restart", async () => {
  const { card, hass, callWS, subscribeMessage, unsubscribe } = setup();
  const days = [{}, { "person.example": [trip] }, { "person.example": [trip, stop] }];
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(type === "route_timeline/day" ? days.shift() : { token: "demo" }),
  );
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("No trips or stops");
  });
  unsubscribe.mockRejectedValueOnce({ code: 3, message: "Connection lost" });
  subscribeMessage.mockRejectedValueOnce({ code: "not_loaded", message: "Route Timeline is not configured" });
  const loading = (components: string[]) => ({ ...hass, config: { ...hass.config, components } });
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Cannot subscribe");
  });
  card.hass = loading(["http"]);
  card.hass = loading(["http", "route_timeline"]);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  card.hass = loading(["http", "route_timeline", "zone"]);
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(subscribeMessage.mock.calls.map((call) => call[2])).toEqual(Array(3).fill({ resubscribe: false }));
  subscribeMessage.mock.calls[2][0]("*");
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
});

it.each([
  {
    mode: "auto",
    dark: true,
    paint: {
      "raster-brightness-min": 1,
      "raster-brightness-max": 0.1,
      "raster-hue-rotate": 180,
      "raster-saturation": -0.35,
    },
  },
  { mode: "light", dark: false, paint: {} },
] as const)("follows the dashboard theme with the map set to $mode", async ({ mode, dark, paint }) => {
  const { card, hass, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValueOnce({ "person.example": [trip] })
    .mockResolvedValue({ token: "renewed" });
  card.setConfig({ theme_mode: mode, group_by_tracker: true });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelector("h3")?.textContent.replace(/\s+/g, " ").trim()).toBe("Sam1 km");
    expect(map.options).toHaveBeenCalledOnce();
  });
  const sheets = () => root.querySelector("route-timeline-map")?.shadowRoot?.adoptedStyleSheets ?? [];
  const [maplibre] = sheets();
  card.hass = { ...hass, themes: { darkMode: true } };
  await vi.waitFor(() => {
    expect(map.options).toHaveBeenCalledTimes(2);
  });
  expect(root.querySelector("article[dark][grouped]")).not.toBeNull();
  expect(root.querySelector("route-timeline-map")?.hasAttribute("dark")).toBe(dark);
  expect(map.options.mock.calls[1][0].style).toHaveProperty("layers.0.paint", paint);
  expect(sheets()).toHaveLength(2);
  expect(sheets()[0]).toBe(maplibre);
});

it("keeps both ends of a date-line crossing in one viewport", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      {
        ...trip,
        path: [
          [179.99, 1],
          [-179.99, 1],
        ],
      },
    ],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  const [bounds] = map.fit.mock.calls[0];
  expect(bounds.getEast() - bounds.getWest()).toBeCloseTo(0.02);
  expect(map.data.mock.calls[0][0]).toHaveProperty("features.0.geometry.coordinates.1", [180.01, 1]);
});

it("keeps a distant trip short when another tracker is on the opposite meridian", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...stop, start: 0, center: [121.56, 25] },
      {
        ...trip,
        path: [
          [-58.45, -34],
          [-58.43, -34],
        ],
      },
    ],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  const [bounds] = map.fit.mock.calls[0];
  expect(bounds.getEast() - bounds.getWest()).toBeCloseTo(180.01);
  expect(map.data.mock.calls[0][0]).toHaveProperty("features.1.geometry.coordinates", [
    [301.55, -34],
    [301.57, -34],
  ]);
});

it("clears a day error after a successful retry", async () => {
  const { card, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Unable to load");
  });
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
});

it("changes language and units without reloading history", async () => {
  const { card, hass, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "first" })
    .mockResolvedValueOnce({ "person.demo": [trip, stop] })
    .mockResolvedValue({ token: "second" });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("1 km");
  });
  const date = picker(card).value;
  card.hass = { ...hass, language: "de-AT", config: { ...hass.config, unit_system: { length: "mi" } } };
  await vi.waitFor(() => {
    expect(map.options.mock.calls.at(-1)?.[0].locale?.["NavigationControl.ZoomIn"]).toBe("Vergrößern");
  });
  expect(card.renderRoot.textContent).toContain("Routenverlauf");
  expect(card.renderRoot.textContent).toContain("0,62");
  expect(card.renderRoot.textContent).toContain("Aufenthalt");
  expect(picker(card).value).toBe(date);
  expect(subscribeMessage).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/day")).toHaveLength(1);
});

it("localizes the editor and dashboard picker", async () => {
  const { hass } = setup();
  const editor = document.createElement("route-timeline-editor");
  editor.hass = { ...hass, language: "en-GB", localize: (key) => (key === "ui.common.auto" ? "Automatic" : "") };
  document.body.append(editor);
  await editor.updateComplete;
  const form = editor.renderRoot.querySelectorAll<
    HTMLElement & { schema: { selector: { object: { fields: { color: { label: string } } } } }[] }
  >("ha-form")[0];
  expect(form.schema[0].selector.object.fields.color.label).toBe("Colour"); // codespell:ignore colour
  expect(form.schema).toHaveProperty("3.schema.1.selector.select.options.0", { value: "auto", label: "Automatic" });
  document.documentElement.lang = "fr";
  try {
    const dashboard = window as Window & typeof globalThis & { customCards: { type: string; description: string }[] };
    expect(dashboard.customCards.find(({ type }) => type === "route-timeline-card")?.description).toBe(
      "Historique des trajets",
    );
  } finally {
    document.documentElement.lang = "";
  }
});

it.each([
  ["a person", "person.sam", ["route_timeline"], true],
  ["a GPS tracker", "device_tracker.phone", ["route_timeline"], true],
  ["a router tracker", "device_tracker.laptop", ["route_timeline"], false],
  ["another entity", "light.kitchen", ["route_timeline"], false],
  ["a person without the integration", "person.sam", [], false],
])("suggests the card for %s before any track is known", (_, entity, components, suggested) => {
  const { hass } = setup();
  hass.states["device_tracker.phone"] = { attributes: { source_type: "gps" } };
  hass.states["device_tracker.laptop"] = { attributes: { source_type: "router" } };
  expect(suggest({ ...hass, config: { ...hass.config, components } }, entity)).toEqual(
    suggested ? { config: { type: "custom:route-timeline-card", entities: [{ entity }] } } : null,
  );
});

it("suggests the card only for the tracks a card has shown", async () => {
  const { card, hass, callWS } = setup();
  localStorage.setItem("route-timeline-tracks", "{broken");
  expect(suggest(hass, "person.example")).not.toBeNull();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [trip],
    "device_tracker.car": [{ ...trip, start: 30, end: 40 }],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  card.renderRoot.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  await card.updateComplete;
  expect(JSON.parse(localStorage.getItem("route-timeline-tracks") ?? "")).toEqual([
    "person.example",
    "device_tracker.car",
  ]);
  expect([suggest(hass, "device_tracker.car"), suggest(hass, "person.other")]).toEqual([
    { config: { type: "custom:route-timeline-card", entities: [{ entity: "device_tracker.car" }] } },
    null,
  ]);
  const blocked = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  expect(() => suggest(hass, "person.example")).toThrow("Blocked");
  blocked.mockRestore();
});

function suggest(hass: Hass, entity: string) {
  const dashboard = window as Window &
    typeof globalThis & {
      customCards: { type: string; getEntitySuggestion: (hass: Hass, entity: string) => unknown }[];
    };
  const card = dashboard.customCards.find(({ type }) => type === "route-timeline-card");
  return card?.getEntitySuggestion(hass, entity);
}

it("spans the section grid and links its documentation", () => {
  const { card } = setup();
  expect(card.getGridOptions()).toEqual({ columns: "full", min_columns: 6 });
  const dashboard = window as Window & typeof globalThis & { customCards: Record<string, unknown>[] };
  expect(dashboard.customCards.find(({ type }) => type === "route-timeline-card")).toMatchObject({
    preview: true,
    documentationURL: "https://ha-route-timeline.readthedocs.io/en/latest/setup.html",
  });
});

it("uses the latest language if it changes before the first render", async () => {
  const { card, hass, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "first" }).mockResolvedValue({});
  card.setConfig({});
  card.hass = { ...hass, language: "hu" };
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Nincsenek utak vagy megállások");
  });
  const { locale } = map.options.mock.calls[0][0];
  expect([locale?.["NavigationControl.ZoomIn"], locale?.["AttributionControl.ToggleAttribution"]]).toEqual([
    "Nagyítás",
    "A térkép forrása",
  ]);
  expect(map.options).toHaveBeenCalledTimes(1);
});

it("uses the latest theme if it changes before the first render", async () => {
  const { card, hass, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "first" }).mockResolvedValue({});
  card.setConfig({});
  card.hass = { ...hass, themes: { darkMode: true } };
  await vi.waitFor(() => {
    expect(map.options).toHaveBeenCalledOnce();
  });
  expect(card.renderRoot.querySelectorAll("route-timeline-map")[0].hasAttribute("dark")).toBe(true);
  expect(map.options.mock.calls[0][0].style).toHaveProperty(["layers", 0, "paint", "raster-hue-rotate"], 180);
});

it("renders completed days while updates keep arriving", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2025-03-09T12:00Z"));
  const { card, callWS, subscribeMessage, requests } = setup();
  const days = Array.from({ length: 6 }, () => Promise.withResolvers<unknown>());
  callWS.mockResolvedValueOnce({ token: "demo" });
  for (const day of days) callWS.mockReturnValueOnce(day.promise);
  card.setConfig({ days: 3 });
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(4);
  });
  const refresh = subscribeMessage.mock.calls[0][0];
  const data = { "person.example": [trip] };
  refresh("*");
  for (const day of days.slice(0, 3)) day.resolve(data);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(3);
  });
  expect(card.renderRoot.textContent).toContain("Loading history");
  const range = { type: "route_timeline/days", start: "2025-03-07", end: "2025-03-09" };
  // The refresh of every day also asks where history starts again, since an import can move it.
  expect(requests.mock.calls.filter(([request]) => String(request.type).startsWith("route_timeline/"))).toEqual([
    [{ type: "route_timeline/bounds" }],
    [range],
    [{ type: "route_timeline/bounds" }],
    [range],
  ]);
  card.remove();
  for (const day of days.slice(3)) day.resolve(data);
});

it("leaves one finger and the wheel to the dashboard outside panel views", async () => {
  const { card, callWS, hass } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.hass = { ...hass, language: "fr" };
  card.setConfig({});
  await vi.waitFor(() => {
    expect(map.options).toHaveBeenCalledOnce();
  });
  const { cooperativeGestures, locale } = map.options.mock.calls[0][0];
  expect([
    cooperativeGestures,
    locale?.["CooperativeGesturesHandler.WindowsHelpText"],
    locale?.["CooperativeGesturesHandler.MacHelpText"],
    locale?.["CooperativeGesturesHandler.MobileHelpText"],
  ]).toEqual([
    true,
    "Utilisez Ctrl + molette pour zoomer sur la carte",
    "Utilisez ⌘ + molette pour zoomer sur la carte",
    "Utilisez deux doigts pour déplacer la carte",
  ]);
  card.layout = "panel";
  await card.updateComplete;
  card.layout = "masonry";
  await card.updateComplete;
  expect(map.gestures.mock.calls).toEqual([[false], [true]]);
});

it("shows a stops-only panel with the selected dimensions and tracker photo", async () => {
  const { card, callWS, hass } = setup();
  card.hass = { ...hass, states: { "person.demo": { attributes: { entity_picture: "/avatar.png" } } } };
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.demo": [trip, { ...stop, end: 3620 }, { ...stop, start: 3620, end: 7340 }] });
  card.layout = "panel";
  card.setConfig({
    title: "Weekend",
    map_height_px: 420,
    timeline_width: 330,
    hide_moving: true,
    timeline_use_entity_color: false,
    collapsed: "timeline",
  });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  const article = root.querySelectorAll("article")[0];
  expect(card.hasAttribute("panel")).toBe(true);
  expect(article.style.getPropertyValue("--height")).toBe("420px");
  expect(article.style.getPropertyValue("--width")).toBe("330px");
  expect(article.hasAttribute("folded")).toBe(true);
  expect(root.querySelector("img")?.getAttribute("src")).toBe("/avatar.png");
  expect(root.textContent).toContain("Weekend");
  expect(root.textContent).toContain("1 hr 2 min");
  expect(root.querySelector(".stats")?.textContent.trim()).toBe("1 hr");
  expect(root.textContent).not.toContain("Trip");
  root.querySelectorAll<HTMLButtonElement>(".tools button")[1].click();
  await card.updateComplete;
  expect(article.hasAttribute("folded")).toBe(false);
  root.querySelectorAll<HTMLButtonElement>(".tools button")[0].click();
  await card.updateComplete;
  expect(article.hasAttribute("map-hidden")).toBe(true);
});

it.each(["rtl", "ltr"])("fits zones and focuses a selected trip in %s", async (direction) => {
  document.documentElement.dir = direction;
  const { card, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.demo": [{ ...trip, activity: "Sailing" }, stop] });
  card.setConfig({
    theme_mode: "dark",
    scale_ruler: true,
    distance_unit: "imperial",
    default_zoom: 12,
    show_direction: false,
    fit_zones: true,
    show_zones: true,
    hide_unselected_on_map: true,
    activity_icon_map: { Sailing: "mdi:sail-boat" },
    auto_fit: false,
  });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.textContent).toContain("Sailing");
  });
  vi.spyOn(root.querySelectorAll("route-timeline-map")[0], "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1100, 600),
  );
  vi.spyOn(root.querySelectorAll("aside")[0], "getBoundingClientRect").mockReturnValue(new DOMRect(16, 16, 340, 520));
  map.load();
  expect(root.querySelector("ha-icon")).toHaveProperty("icon", "mdi:sail-boat");
  expect(map.fit.mock.calls[0][0].getWest()).toBeLessThan(1);
  expect(map.fit.mock.calls[0]).toMatchObject([
    {},
    { maxZoom: 12, padding: { [direction === "rtl" ? "right" : "left"]: 394 } },
  ]);
  map.observe.mock.calls[0][0]([], new ResizeObserver(vi.fn()));
  expect(root.textContent).toContain("0.62 mi");
  const row = root.querySelectorAll<HTMLButtonElement>(".row")[0];
  row.click();
  expect(map.data.mock.calls.at(-1)?.[0]).toHaveProperty("features.length", 1);
  expect(map.fit.mock.calls.at(-1)?.[0].getWest()).toBe(1);
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(map.data).toHaveBeenCalledTimes(3);
  });
  expect(map.fit).toHaveBeenCalledTimes(3);
  expect(row.getAttribute("aria-pressed")).toBe("true");
  row.click();
  expect(map.data.mock.calls.at(-1)?.[0]).toHaveProperty("features.length", 2);
});

it("keeps the full map width when the panel sits a fraction of a pixel into it", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.demo": [trip, stop] });
  card.setConfig({});
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  vi.spyOn(root.querySelectorAll("route-timeline-map")[0], "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 56, 411.43, 388.4732399),
  );
  vi.spyOn(root.querySelectorAll("aside")[0], "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 444.4732361, 411.43, 455.53),
  );
  map.load();
  expect(map.fit.mock.calls[0]).toMatchObject([{}, { padding: { top: 46, bottom: 54, left: 38, right: 38 } }]);
});

it("dims other routes until the map is reset", async () => {
  const { card, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.demo": [{ ...trip, activity: "Bike" }, stop] });
  card.setConfig({ layout: "horizontal", scale_ruler: true, distance_unit: "metric" });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.textContent).toContain("Bike");
  });
  map.load();
  root.querySelectorAll<HTMLButtonElement>(".row")[0].click();
  expect(map.data.mock.calls.at(-1)?.[0]).toHaveProperty("features.1.properties.opacity", 0.22);
  root.querySelectorAll<HTMLButtonElement>(".fit")[0].click();
  expect(map.data.mock.calls.at(-1)?.[0]).toHaveProperty("features.1.properties.opacity", 1);
});

it("retries the initial subscription and map token on reconnect", async () => {
  const { card, hass, callWS, subscribeMessage } = setup();
  subscribeMessage.mockRejectedValueOnce(new Error("Offline"));
  callWS
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce({ token: "recovered" })
    .mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Cannot subscribe");
  });
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect(card.renderRoot.querySelector('[role="alert"]')).toBeNull();
  expect(subscribeMessage).toHaveBeenCalledTimes(2);
  const url = location.origin + "/api/map_tiles/raster/0/0/0.png";
  expect(map.options.mock.calls[0][0].transformRequest?.(url)).toEqual({
    url,
    headers: { "X-Map-Tiles-Token": "recovered" },
  });
});

it("reaches the tools, then the dates and the list, and the map last, with rows that say they expand", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [trip, stop, { ...trip, start: 320, end: 330 }, { ...stop, start: 330, end: 900 }],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  const order = [...card.renderRoot.querySelectorAll("button, route-timeline-month, route-timeline-map")].map(
    (element) => (element.getAttribute("aria-label") ?? element.className) || element.localName,
  );
  expect(order.slice(0, 6)).toEqual([
    "More options",
    "Map",
    "Route timeline",
    "Previous day",
    "route-timeline-month",
    "Next day",
  ]);
  expect(order.slice(-2)).toEqual(["route-timeline-map", "Fit map"]);
  const [plain, visited] = card.renderRoot.querySelectorAll<HTMLButtonElement>(".row");
  const states = (row: Element) => [row.getAttribute("aria-expanded"), row.getAttribute("aria-controls")];
  expect(states(plain)).toEqual([null, null]);
  expect(states(visited)[0]).toBe("false");
  visited.click();
  await card.updateComplete;
  const [expanded, controls] = states(visited);
  expect([expanded, card.renderRoot.querySelector(".details")?.id]).toEqual(["true", controls]);
});

it("keeps the picked tracker across dates until a day without it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  const late = Promise.withResolvers<unknown>();
  const both = { "person.example": [stop], "device_tracker.other": [stop] };
  callWS.mockImplementation(({ type, date }) => {
    if (type === "map_tiles/access_token") return Promise.resolve({ token: "demo" });
    if (date === "2025-03-11") return late.promise;
    return Promise.resolve(date === "2025-03-12" ? both : { "person.example": [stop] });
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const pressed = () => card.renderRoot.querySelector('nav [aria-pressed="true"]')?.getAttribute("aria-label");
  card.renderRoot.querySelector<HTMLButtonElement>('nav [aria-label="device_tracker.other"]')?.click();
  await card.updateComplete;
  const back = () => card.renderRoot.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.click();
  // While the day before loads, nothing says the tracker is missing from it.
  back();
  await card.updateComplete;
  late.resolve(both);
  await vi.waitFor(() => {
    expect([pressed(), card.renderRoot.querySelectorAll(".row").length]).toEqual(["device_tracker.other", 1]);
  });
  back();
  await vi.waitFor(() => {
    expect(pressed()).toBe("All");
  });
});

it("subscribes again from the Retry button", async () => {
  const { card, callWS, subscribeMessage } = setup();
  subscribeMessage.mockRejectedValueOnce(new Error("Offline"));
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  const alert = await vi.waitFor(() => find(card.renderRoot, '[role="alert"]'));
  expect(alert.querySelector("span")?.textContent).toContain("Cannot subscribe");
  (find(alert, "button") as HTMLButtonElement).click();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect([subscribeMessage.mock.calls.length, card.renderRoot.querySelector('[role="alert"]')]).toEqual([2, null]);
});

it("counts a tracker once if it was selected twice", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({ entities: [{ entity: "person.example" }, { entity: "person.example" }] });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".distances")?.textContent).toBe("1 km");
  });
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
});

it("shows current positions only for the selected trackers on today's map", async () => {
  const { card, hass, callWS } = setup();
  card.hass = {
    ...hass,
    states: { "person.demo": { attributes: { longitude: 2, latitude: 3, friendly_name: "Sam" } } },
  };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.demo": [stop], "person.other": [trip] });
  card.setConfig({ default_fit: "current_location", group_by_tracker: true });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll("h3")).toHaveLength(2);
  });
  map.load();
  expect(map.marker.mock.calls[0][0].textContent).toBe("S");
  expect(map.fit.mock.calls[0][0].toArray()).toEqual([
    [2, 3],
    [2, 3],
  ]);
  root.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  expect(map.marker).toHaveBeenCalledTimes(1);
  root.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.click();
  await vi.waitFor(() => {
    expect(map.fit.mock.calls.at(-1)?.[0].getNorth()).toBe(2);
  });
  expect(map.clearMarker).toHaveBeenCalledOnce();
  root.querySelector<HTMLButtonElement>('[aria-label="Next day"]')?.click();
  await vi.waitFor(() => {
    expect(map.marker).toHaveBeenCalledTimes(2);
  });
  card.remove();
  expect(map.clearMarker).toHaveBeenCalledTimes(2);
});

it.each([
  { follow: true, date: "2025-04-01" },
  { follow: false, date: "2025-03-30" },
])("handles local midnight with follow=$follow", async ({ follow, date }) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2025-03-31T23:59:45Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [stop] });
  card.setConfig({ hide_current_location: true });
  await vi.advanceTimersByTimeAsync(0);
  choose(card, follow ? "2025-03-31" : "2025-03-30");
  await vi.advanceTimersByTimeAsync(60000);
  expect(picker(card).value).toBe(date);
  expect(callWS.mock.calls.at(-1)?.[0].date).toBe(date);
});

it.each(["12", "language", "system"] as const)("uses the %s clock without reloading the day", async (time_format) => {
  const { card, hass, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".row time")?.textContent).toContain("00:00");
  });
  card.hass = { ...hass, language: "en-US", locale: { time_format } };
  await card.updateComplete;
  const clock = new Intl.DateTimeFormat(time_format === "system" ? undefined : "en-US", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
  });
  expect(card.renderRoot.querySelector(".row time")?.textContent).toContain(clock.format(10000));
  expect(card.renderRoot.querySelector("summary time")).toBeNull();
  expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/day")).toHaveLength(1);
});

it("returns to all tracks when the selected one is removed", async () => {
  const { card, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValueOnce({ "person.example": [trip] })
    .mockResolvedValue({ "person.other": [stop] });
  card.setConfig({});
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelector("nav")?.textContent).toContain("Sam");
  });
  root.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(root.querySelector("nav")?.textContent).toContain("person.other");
  });
  expect(root.querySelector("nav button")?.getAttribute("aria-pressed")).toBe("true");
});

it.each([
  [0, 0],
  [300, 1],
  [1, -181],
])("excludes invalid live positions at %s, %s", async (latitude, longitude) => {
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, states: { "person.example": { attributes: { latitude, longitude } } } };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({ default_fit: "current_location" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  expect(map.marker).not.toHaveBeenCalled();
  expect(map.fit.mock.calls[0][0].toArray()).toEqual([
    [1, 1],
    [1, 2],
  ]);
});

it("updates the zone polygon and bounds after a zone is removed", async () => {
  const { card, hass, callWS, subscribeMessage } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [stop] });
  card.setConfig({ show_zones: true, fit_zones: true });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  expect(map.fit.mock.calls[0][0].getSouth()).toBeLessThan(1);
  card.hass = { ...hass, states: {} };
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(map.fit.mock.calls.at(-1)?.[0].getSouth()).toBe(2);
  });
  expect(map.data).toHaveBeenCalledWith({ type: "FeatureCollection", features: [] });
});

it("rebuilds zone polygons only when a zone changes", async () => {
  const { card, hass, callWS, subscribeMessage } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [stop] });
  card.setConfig({ show_zones: true });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  const polygons = () =>
    map.data.mock.calls.filter(([data]) => data.features.some(({ geometry }) => geometry.type === "Polygon")).length;
  const redraw = async (states: Hass["states"]) => {
    const calls = map.data.mock.calls.length;
    card.hass = { ...hass, states };
    subscribeMessage.mock.calls[0][0]("*");
    await vi.waitFor(() => {
      expect(map.data.mock.calls.length).toBeGreaterThan(calls);
    });
    return polygons();
  };
  const before = polygons();
  const person = await redraw({ ...hass.states, "person.example": { attributes: { friendly_name: "Sam" } } });
  const zone = await redraw({ ...hass.states, "zone.a": { attributes: { latitude: 2, longitude: 1, radius: 10 } } });
  expect([person, zone]).toEqual([before, before + 1]);
});

it("retries a failed refresh when navigating to an overlapping range", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { card, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ "person.example": [trip] })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue({ "person.other": [stop] });
  card.setConfig({ days: 2 });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.textContent).toContain("Sam");
  });
  const previous = callWS.mock.calls[2][0];
  subscribeMessage.mock.calls[0][0](String(previous.date));
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => {
    expect(root.textContent).toContain("Unable to load");
  });
  expect(root.querySelector(".row")).toBeNull();
  // Ending the range on the failed day keeps it in view, one day further back.
  const end = (await fields(card))[1];
  end.value = String(previous.date);
  end.dispatchEvent(new Event("blur"));
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  // Read, refreshed and failed, then read again for the new range.
  expect(days(callWS).slice(1, 4)).toEqual([previous.date, previous.date, previous.date]);
  expect(root.textContent).not.toContain("Sam");
});

it("uses current tracker names and preserves explicit labels", async () => {
  const { card, hass, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.example": [trip], "person.other": [stop] });
  card.setConfig({ entities: [{ entity: "person.example" }, { entity: "person.other", name: "Custom" }] });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelector(".row")?.textContent).toContain("Sam");
  });
  choose(card, "2020-03-01");
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(3);
  });
  await callWS.mock.results[2].value;
  await vi.waitFor(() => {
    expect(root.querySelector(".row")?.textContent).toContain("Sam");
  });
  card.hass = {
    ...hass,
    states: {
      "person.example": { attributes: { friendly_name: "Jamie" } },
      "person.other": { attributes: { friendly_name: "Alex" } },
    },
  };
  await card.updateComplete;
  expect(root.querySelector(".row")?.textContent).toContain("Jamie");
  expect(callWS).toHaveBeenCalledTimes(3);
  expect([...root.querySelectorAll("nav button")].map((button) => button.getAttribute("aria-label"))).toEqual([
    "All",
    "Jamie",
    "Custom",
  ]);
});

it("fits the configured days on first load with live auto fit off", async () => {
  const { card, callWS } = setup();
  const previous = Promise.withResolvers<unknown>();
  callWS
    .mockResolvedValueOnce({ token: "sample" })
    .mockResolvedValueOnce({ "person.example": [trip] })
    .mockResolvedValueOnce({})
    .mockReturnValueOnce(previous.promise);
  card.setConfig({ days: 3, auto_fit: false });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(4);
  });
  map.load();
  previous.resolve({ "person.example": [{ ...stop, center: [2, 3] }] });
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  expect(map.fit.mock.calls.at(-1)?.[0].getNorth()).toBe(3);
});

it("updates a tracker picture even when the name stays the same", async () => {
  const { card, hass, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.other": [trip] });
  card.setConfig({});
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelector("nav")?.textContent).toContain("person.other");
  });
  card.hass = { ...hass, states: { "person.other": { attributes: { entity_picture: "/new.png" } } } };
  await card.updateComplete;
  expect(root.querySelector("nav img")?.getAttribute("src")).toBe("/new.png");
  card.hass = { ...hass, states: { "person.other": { attributes: { entity_picture: "/new.png", latitude: 4 } } } };
  expect(card.isUpdatePending).toBe(false);
  card.hass = hass;
  await card.updateComplete;
  expect(root.querySelector("nav img")).toBeNull();
});

it("fits all days when the server refreshes before the last outstanding request fails", async () => {
  const { card, callWS, subscribeMessage } = setup();
  const previous = Promise.withResolvers<unknown>();
  callWS
    .mockResolvedValueOnce({ token: "sample" })
    .mockRejectedValueOnce(new Error("Offline"))
    .mockReturnValueOnce(previous.promise)
    .mockResolvedValueOnce({ "person.example": [trip] })
    .mockResolvedValueOnce({ "person.example": [{ ...stop, center: [2, 3] }] });
  card.setConfig({ days: 2, auto_fit: false });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(3);
  });
  map.load();
  subscribeMessage.mock.calls[0][0]("*");
  previous.reject(new Error("Offline"));
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  expect(map.fit.mock.calls.at(-1)?.[0].getNorth()).toBe(3);
});

it.each([
  { width: 411, height: 300, padding: { top: 46, bottom: 54, left: 345.66, right: 33.34 } },
  { width: 1100, height: 80, padding: { top: 22.08, bottom: 25.92, left: 394, right: 38 } },
])("shrinks the fit padding to leave room on a $width × $height map", async ({ width, height, padding }) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(1);
  });
  const view = root.querySelectorAll("route-timeline-map")[0];
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1100, 600));
  vi.spyOn(root.querySelectorAll("aside")[0], "getBoundingClientRect").mockReturnValue(new DOMRect(16, 16, 340, 520));
  Object.defineProperties(view.renderRoot.querySelectorAll("#map")[0], {
    clientWidth: { value: width },
    clientHeight: { value: height },
  });
  map.load();
  const actual = map.fit.mock.calls[0][1].padding as Record<string, number>;
  expect(Object.fromEntries(Object.entries(actual).map(([side, value]) => [side, Number(value.toFixed(2))]))).toEqual(
    padding,
  );
});

it("keeps the view on resize with auto fit off once the map has been fitted at its size", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({ auto_fit: false, collapsed: "map" });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  const view = root.querySelectorAll("route-timeline-map")[0];
  const container = view.renderRoot.querySelectorAll<HTMLElement>("#map")[0];
  const resize = map.observe.mock.calls[0][0];
  map.load();
  Object.defineProperties(container, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  resize([], new ResizeObserver(vi.fn()));
  resize([], new ResizeObserver(vi.fn()));
  expect(map.fit).toHaveBeenCalledTimes(2);
});

async function zoomed(config: Config = {}) {
  const context = setup();
  const { card, callWS } = context;
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig(config);
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row").length).toBeGreaterThanOrEqual(2);
  });
  const container = root.querySelectorAll("route-timeline-map")[0].renderRoot.querySelectorAll<HTMLElement>("#map")[0];
  Object.defineProperties(container, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  map.load();
  map.handlers.get("movestart")?.({ originalEvent: new WheelEvent("wheel") });
  map.fit.mockClear();
  return context;
}

async function liveUpdate({ subscribeMessage, callWS }: ReturnType<typeof setup>) {
  const before = map.data.mock.calls.length;
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(3);
  });
  await vi.waitFor(() => {
    expect(map.data.mock.calls.length).toBeGreaterThan(before);
  });
}

it("keeps the viewer's zoom when live positions arrive", async () => {
  const context = await zoomed();
  await liveUpdate(context);
  expect(map.fit).not.toHaveBeenCalled();
});

it("keeps the viewer's zoom when the map resizes", async () => {
  await zoomed();
  map.observe.mock.calls[0][0]([], new ResizeObserver(vi.fn()));
  expect(map.fit).not.toHaveBeenCalled();
});

it("follows live positions again after fit map", async () => {
  const context = await zoomed();
  context.card.renderRoot.querySelectorAll<HTMLButtonElement>(".fit")[0].click();
  await liveUpdate(context);
  expect(map.fit).toHaveBeenCalledTimes(2);
});

it("fits one day picked from the shown range after the viewer zoomed", async () => {
  const { card } = await zoomed({ days: 2 });
  const month = card.renderRoot.querySelectorAll<HTMLElement & { value: string }>("route-timeline-month")[0];
  month.dispatchEvent(new CustomEvent("select", { detail: month.value }));
  await vi.waitFor(() => {
    expect(map.fit).toHaveBeenCalled();
  });
});

it("follows live positions after a move the card made itself", async () => {
  const context = await zoomed();
  context.card.renderRoot.querySelectorAll<HTMLButtonElement>(".fit")[0].click();
  map.handlers.get("movestart")?.({});
  map.fit.mockClear();
  await liveUpdate(context);
  expect(map.fit).toHaveBeenCalledTimes(1);
});

it("keeps the map and the viewer's zoom when Home Assistant reconnects", async () => {
  const { card, hass, callWS } = await zoomed();
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.waitFor(() => {
    expect(map.tiles).toHaveBeenCalledWith([location.origin + "/api/map_tiles/raster/{z}/{x}/{y}.png"]);
  });
  expect(callWS.mock.calls.filter(([{ type }]) => type === "map_tiles/access_token")).toHaveLength(2);
  expect(map.remove).not.toHaveBeenCalled();
  expect(map.fit).not.toHaveBeenCalled();
});

it("waits for its configuration before drawing a map after a reconnect", async () => {
  const { card, hass } = setup();
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await card.updateComplete;
  expect(map.options).not.toHaveBeenCalled();
});

it("asks for the tile token again shortly when it fails on reconnect", async () => {
  const { card, hass, callWS } = await zoomed();
  vi.useFakeTimers();
  const token = vi
    .fn<() => Promise<unknown>>()
    .mockRejectedValueOnce({ code: "unknown_command", message: "Unknown command." })
    .mockResolvedValue({ token: "again" });
  callWS.mockImplementation(({ type }) =>
    type === "map_tiles/access_token" ? token() : Promise.resolve({ "person.example": [trip, stop] }),
  );
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  const view = card.renderRoot.querySelectorAll("route-timeline-map")[0];
  await vi.advanceTimersByTimeAsync(0);
  await view.updateComplete;
  expect([view.renderRoot.querySelector('[role="status"]') !== null, map.tiles.mock.calls.length]).toEqual([true, 0]);
  await vi.advanceTimersByTimeAsync(5000);
  await view.updateComplete;
  expect([view.renderRoot.querySelector('[role="status"]'), map.tiles.mock.calls.length]).toEqual([null, 1]);
});

it("stops asking for the tile token once the map is gone", async () => {
  const { card, hass, callWS } = await zoomed();
  vi.useFakeTimers();
  const token = vi.fn<() => Promise<unknown>>().mockRejectedValue({ code: 3 });
  callWS.mockImplementation(({ type }) =>
    type === "map_tiles/access_token" ? token() : Promise.resolve({ "person.example": [trip, stop] }),
  );
  const asked = () => callWS.mock.calls.filter(([{ type }]) => type === "map_tiles/access_token").length;
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.advanceTimersByTimeAsync(0);
  card.remove();
  const before = asked();
  await vi.advanceTimersByTimeAsync(600000);
  expect(asked()).toBe(before);
});

it("leaves a map torn down while its reconnect token was on the way", async () => {
  const { card, hass, callWS } = await zoomed();
  const token = Promise.withResolvers<unknown>();
  callWS.mockReturnValueOnce(token.promise);
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.waitFor(() => {
    expect(callWS.mock.calls.at(-1)?.[0].type).toBe("map_tiles/access_token");
  });
  card.remove();
  token.resolve({ token: "late" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(map.tiles).not.toHaveBeenCalled();
});

it("fits the first routes even after a gesture before the map loaded", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.handlers.get("movestart")?.({ originalEvent: new WheelEvent("wheel") });
  map.load();
  expect(map.fit).toHaveBeenCalledOnce();
});

it("fits the map again when the viewer switches zones on", async () => {
  const { card } = await zoomed();
  const dialog = await settings(card);
  await flip(card, dialog, 0, "Zones");
  await vi.waitFor(() => {
    expect(map.options).toHaveBeenCalledTimes(2);
  });
  map.load();
  expect(map.fit).toHaveBeenCalledOnce();
});

it("keeps the viewer's view when the theme rebuilds the map", async () => {
  const { card, hass } = await zoomed();
  map.options.mockClear();
  card.hass = { ...hass, themes: { darkMode: true } };
  await vi.waitFor(() => {
    expect(map.options).toHaveBeenCalledOnce();
  });
  expect(map.options.mock.calls[0][0]).toMatchObject({ center: { lng: 5, lat: 6 }, zoom: 14, bearing: 30, pitch: 10 });
  map.load();
  map.observe.mock.calls.at(-1)?.[0]([], new ResizeObserver(vi.fn()));
  expect(map.fit).not.toHaveBeenCalled();
});

it("keeps the viewer's zoom when a failed refresh is followed by a good one", async () => {
  const context = await zoomed();
  const { subscribeMessage, callWS, card } = context;
  callWS.mockRejectedValueOnce(new Error("Offline"));
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(0);
  });
  subscribeMessage.mock.calls[0][0]("*");
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  expect(map.fit).not.toHaveBeenCalled();
});

it.each([
  { auto_fit: true, fits: 2 },
  { auto_fit: false, fits: 1 },
])("refits when the timeline folds over the map with auto fit $auto_fit", async ({ auto_fit, fits }) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({ auto_fit });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  const view = root.querySelectorAll("route-timeline-map")[0];
  const container = view.renderRoot.querySelectorAll<HTMLElement>("#map")[0];
  Object.defineProperties(container, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  map.load();
  [...root.querySelectorAll<HTMLButtonElement>(".tools button")].at(-1)?.click();
  await vi.waitFor(() => {
    expect(map.resize).toHaveBeenCalledTimes(2);
  });
  expect(map.fit).toHaveBeenCalledTimes(fits);
});

it("folds the timeline while the map is unavailable", async () => {
  const { card, callWS } = setup();
  callWS.mockImplementation(({ type }) =>
    type === "map_tiles/access_token" ? Promise.reject(new Error("Offline")) : Promise.resolve({}),
  );
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("route-timeline-map")[0].renderRoot.textContent).toContain(
      "Map unavailable",
    );
  });
  [...card.renderRoot.querySelectorAll<HTMLButtonElement>(".tools button")].at(-1)?.click();
  await card.updateComplete;
  expect([card.renderRoot.querySelectorAll("article")[0].hasAttribute("folded"), map.resize.mock.calls.length]).toEqual(
    [true, 0],
  );
});

it("heads each day of a range with its date and reopens a folded day for a map pick", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockImplementation(({ date }) => {
    const start = Date.parse(String(date)) / 1000 + 43200;
    return Promise.resolve({ "person.example": [{ ...stop, start, end: start + 300 }] });
  });
  card.setConfig({ days: 2 });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(2);
  });
  // Each day's header counts its stops.
  expect([...root.querySelectorAll("summary .count")].map((count) => count.textContent.trim())).toEqual([
    "Stops 1",
    "Stops 1",
  ]);
  expect([...root.querySelectorAll("summary time")].map((time) => time.textContent)).toEqual([
    "Tue, Mar 11, 2025",
    "Wed, Mar 12, 2025",
  ]);
  map.load();
  const [earlier] = root.querySelectorAll("details");
  earlier.open = false;
  // The map lists the newest day first.
  map.query.mockReturnValue([
    { layer: { id: "stops" }, properties: { index: 1, opacity: 1 }, geometry: { type: "Point", coordinates: [1, 2] } },
  ]);
  map.handlers.get("click")?.({ point: { x: 0, y: 0 } });
  await vi.waitFor(() => {
    expect(earlier.open).toBe(true);
  });
});

it("leaves out the day header on one day", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  expect(card.renderRoot.querySelectorAll("details, summary")).toHaveLength(0);
});

it.each([
  { code: "unknown_command", details: 2, error: "" },
  { code: "home_assistant_error", details: 0, error: "Unable to load Sat, Mar 8, 2025 and Sun, Mar 9, 2025" },
])("loads a range day by day only from a backend without range reads ($code)", async ({ code, details, error }) => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2025-03-09T12:00:00Z") });
  const { card, callWS, requests } = setup();
  requests.mockImplementation((request) =>
    request.type === "route_timeline/days" ? Promise.reject(Object.assign(new Error(code), { code })) : callWS(request),
  );
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [stop] });
  card.setConfig({ days: 2 });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll("details").length + root.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0);
  });
  expect([
    root.querySelectorAll("details").length,
    root.querySelector('[role="alert"] span')?.textContent ?? "",
  ]).toEqual([details, error]);
});

it("selects what a tap on the map hits, preferring stops, and reveals its details", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [trip, stop, { ...trip, start: 320, end: 330 }, { ...stop, start: 330, end: 900 }],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  map.load();
  const reveal = vi.fn();
  Element.prototype.scrollIntoView = reveal;
  map.query.mockReturnValue([
    { layer: { id: "paths" }, properties: { index: 2, opacity: 1 }, geometry: { type: "Point", coordinates: [4, 4] } },
    { layer: { id: "stops" }, properties: { index: 1, opacity: 1 }, geometry: { type: "Point", coordinates: [9, 9] } },
  ]);
  map.handlers.get("click")?.({ point: { x: 4, y: 4 } });
  await card.updateComplete;
  await card.updateComplete;
  const rows = card.renderRoot.querySelectorAll(".row");
  expect(rows[1].getAttribute("aria-pressed")).toBe("true");
  const revealed = () => (reveal.mock.contexts as Element[]).map((element) => element.className);
  // The details come into view first, then the row, so a tall details block cannot push the row out.
  expect([revealed(), reveal.mock.calls[0]]).toEqual([["details", "row"], [{ block: "nearest" }]]);
  expect(card.renderRoot.querySelector(".details .line")?.textContent.trim()).toBe("Visit 1 of 2, 7 min on average");
  rows[3].dispatchEvent(new MouseEvent("click"));
  await card.updateComplete;
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details")?.textContent).toContain("previous Jan 1, 00:00");
  expect(revealed()).toEqual(["details", "row", "details", "row"]);
  map.handlers.get("mousemove")?.({ point: { x: 4, y: 4 } });
  expect(map.canvas.style.cursor).toBe("pointer");
  map.query.mockReturnValue([]);
  map.handlers.get("mousemove")?.({ point: { x: 4, y: 4 } });
  expect(map.canvas.style.cursor).toBe("");
  map.handlers.get("click")?.({ point: { x: 4, y: 4 } });
  await card.updateComplete;
  expect(card.renderRoot.querySelectorAll('.row[aria-pressed="true"]')).toHaveLength(1);
});

it("picks the route closest to a tap and steps through overlapping ones in timeline order", async () => {
  const { card, callWS } = setup();
  const rides = [trip, stop, { ...trip, start: 320, end: 330 }, { ...trip, start: 330, end: 340 }];
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": rides });
  card.setConfig({ collapsed: "timeline" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  map.load();
  const pressed = () =>
    [...card.renderRoot.querySelectorAll(".row")].findIndex((row) => row.getAttribute("aria-pressed") === "true");
  // The selected route is drawn opaque and the others dimmed, as on the real map.
  const route = (index: number, coordinates: number[][]) => ({
    layer: { id: "paths" },
    properties: { index, opacity: [-1, index].includes(pressed()) ? 1 : 0.22 },
    // Routes split by a gap come as several lines.
    geometry:
      index === 0
        ? { type: "LineString" as const, coordinates }
        : { type: "MultiLineString" as const, coordinates: [coordinates] },
  });
  const across = (y: number) => [
    [-5, y],
    [5, y],
  ];
  const tap = async (...routes: [number, number[][]][]) => {
    map.query.mockReturnValue(routes.map(([index, coordinates]) => route(index, coordinates)));
    map.handlers.get("click")?.({ point: { x: 0, y: 0 } });
    await card.updateComplete;
    await card.updateComplete;
    return pressed();
  };
  expect(await tap([2, across(6)], [0, across(1)])).toBe(0);
  expect(card.renderRoot.querySelector("article")?.hasAttribute("folded")).toBe(false);
  // Routes within two pixels of the closest one count as under the tap.
  const stacked: [number, number[][]][] = [
    [3, across(2)],
    [2, across(1)],
    [0, across(1)],
  ];
  const taps = [];
  for (let count = 0; count < 4; count++) taps.push(await tap(...stacked));
  expect(taps).toEqual([2, 3, 0, 2]);
  // A route whose line would pass the tap only if it went on past its end is not the closest one.
  const short: [number, number[][]] = [
    0,
    [
      [5, 0],
      [10, 0],
    ],
  ];
  expect(await tap(short, [3, across(3)])).toBe(3);
});

it("ignores trips the timeline hides on the map", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({ hide_moving: true });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  const hidden = {
    layer: { id: "paths" },
    properties: { index: 0, opacity: 1 },
    geometry: { type: "LineString" as const, coordinates: [[0, 0]] },
  };
  map.query.mockImplementation((_, { layers }) => [hidden].filter(({ layer }) => layers.includes(layer.id)));
  map.handlers.get("mousemove")?.({ point: { x: 0, y: 0 } });
  expect(map.canvas.style.cursor).toBe("");
  map.handlers.get("click")?.({ point: { x: 0, y: 0 } });
  await card.updateComplete;
  expect(card.renderRoot.querySelectorAll('.row[aria-pressed="true"]')).toHaveLength(0);
});

it.each([
  ["a shared place", { place_id: "cafe", center: [5, 5] }, 2],
  ["another place", { place_id: "shop" }, 1],
  ["the same zone", { zone: "Gym" }, 2],
  ["a nearby unnamed spot", { center: [1.0005, 2] }, 2],
  ["a distant unnamed spot", { center: [1.01, 2] }, 1],
])("counts visits at %s", async (_, other, count) => {
  const { card, callWS } = setup();
  const first = { ...stop, place_id: "cafe", zone: "zone" in other ? "Gym" : null };
  const second = { ...stop, place_id: undefined, ...other, start: 400, end: 500 };
  if (!("place_id" in other)) Object.assign(first, { place_id: undefined });
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [first, second] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const visit = async (index: number) => {
    card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[index].click();
    await card.updateComplete;
    return card.renderRoot.querySelector(".details .line")?.textContent.trim();
  };
  // Each visit says where it falls among the visits to that place, and a lone visit says so.
  expect([await visit(0), await visit(1)]).toEqual(
    count === 2
      ? [expect.stringMatching(/^Visit 1 of 2, /), expect.stringMatching(/^Visit 2 of 2, .* · previous /)]
      : ["Only visit in this period", "Only visit in this period"],
  );
});

it.each([
  ["dims", {}, [1, 1, 0.22], [0, 1, 2]],
  ["hides", { hide_unselected_on_map: true }, [1, 1], [0, 1]],
])("dashes sparse routes and %s what is not part of a selected car ride", async (_, config, opacity, indexes) => {
  const { card, hass, callWS } = setup();
  hass.states["device_tracker.car"] = { attributes: { friendly_name: "Car" } };
  const ride = { ...trip, activity: "Walking", sparse: true, vehicle: "device_tracker.car" };
  const drive = {
    ...trip,
    start: 5,
    end: 25,
    path: [
      [1, 1],
      [1, 1.5],
      [1, 2.5],
    ],
  };
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.example": [ride], "device_tracker.car": [drive, { ...trip, start: 400, end: 500 }] });
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(3);
  });
  map.load();
  const row = card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[1];
  expect(row.textContent).toContain("Sam · Car");
  const drawn = () => (map.data.mock.calls.at(-1)?.[0].features ?? []).map(({ properties }) => properties);
  expect(drawn()).toMatchObject([{ sparse: false }, { sparse: true }, { sparse: false }]);
  row.click();
  expect(drawn()).toEqual(
    indexes.map((index, position): unknown => expect.objectContaining({ index, opacity: opacity[position] })),
  );
  expect(map.fit.mock.calls.at(-1)?.[0].getNorth()).toBe(2.5);
});

it("names a drive Driving with the car icon whatever the phone reported", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...trip, activity: "Walking", vehicle: "device_tracker.unnamed" },
      { ...trip, start: 30, end: 40, activity: "Walking", riders: ["person.other"] },
      { ...trip, start: 50, end: 60, activity: "Walking", energy_kwh: 1 },
      { ...trip, start: 70, end: 80, activity: "Walking" },
    ],
  });
  card.setConfig({ group_by_tracker: true, summary: "expanded" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  const rows = [...card.renderRoot.querySelectorAll(".row")];
  // With one tracker shown, only the car it rode in is named.
  expect(rows[0].querySelector("strong + small")?.textContent).toBe("device_tracker.unnamed");
  expect(
    rows.map((row) => [row.querySelector("strong")?.textContent, row.querySelector("i path")?.getAttribute("d")]),
  ).toEqual([
    ["Driving", mdiCar],
    ["Driving", mdiCar],
    ["Driving", mdiCar],
    ["Walking", mdiWalk],
  ]);
  expect(
    [...card.renderRoot.querySelectorAll(".activities li > span:first-of-type")].map((name) => name.textContent),
  ).toEqual(["Driving", "Walking"]);
});

it("names modes in the dashboard language and keeps icons keyed on reported states", async () => {
  const { card, callWS, hass } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...trip, activity: "Driving" },
      { ...trip, start: 30, end: 40, activity: "Bike" },
      { ...trip, start: 50, end: 60, activity: "Sailing" },
      { ...trip, start: 70, end: 80 },
    ],
  });
  card.hass = { ...hass, language: "de" };
  card.setConfig({ activity_icon_map: { automotive: "mdi:car-sports", Fahrt: "mdi:help" } });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  const rows = [...card.renderRoot.querySelectorAll(".row")];
  expect(rows.map((row) => row.querySelector("strong")?.textContent.trim())).toEqual([
    "Fahren",
    "Fahrrad",
    "Sailing",
    "Fahrt",
  ]);
  expect(rows.map((row) => row.querySelector<HTMLElement & { icon: string }>("ha-icon")?.icon ?? null)).toEqual([
    "mdi:car-sports",
    null,
    null,
    "mdi:help",
  ]);
});

it("flags sparse trips in the row and its details", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...trip, sparse: true },
      { ...trip, start: 30, end: 40 },
    ],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const rows = card.renderRoot.querySelectorAll<HTMLButtonElement>(".row");
  expect(rows[0].querySelector(".badge")?.getAttribute("aria-label")).toBe("Few GPS points, stops may be missing");
  expect(rows[1].querySelector(".badges")).toBeNull();
  rows[0].click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details .line")?.textContent).toBe("Few GPS points, stops may be missing");
});

it("plugs extra badges, details and actions into rows", async () => {
  const { card, callWS } = setup();
  const act = vi.fn();
  extend({
    badges: ({ segment }) =>
      "path" in segment && segment.activity === "Ferry"
        ? [badge(mdiCar, "One", 3), badge(mdiCar, "Two"), badge(mdiCar, "Three")]
        : [],
    details: ({ segment }) => ("path" in segment && segment.activity === "Ferry" ? line(mdiCar, "Deck 2") : null),
    actions: ({ segment }) =>
      "path" in segment && segment.activity === "Ferry" ? [html`<button @click=${act}>Act</button>`] : [],
  });
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...trip, activity: "Ferry" },
      { ...trip, start: 30, end: 40 },
    ],
  });
  card.setConfig({ timeline_use_entity_color: false });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const rows = card.renderRoot.querySelectorAll<HTMLButtonElement>(".row");
  expect([...rows[0].querySelectorAll(".badge")].map((item) => item.getAttribute("aria-label"))).toEqual([
    "One",
    "Two",
  ]);
  expect(rows[0].querySelector(".badge")?.textContent).toBe("3");
  expect(rows[1].querySelector(".badges")).toBeNull();
  rows[1].click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details")).toBeNull();
  rows[0].click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details .line")?.textContent).toBe("Deck 2");
  expect(card.renderRoot.querySelector<HTMLElement>(".details")?.style.getPropertyValue("--track")).toBe("");
  card.renderRoot.querySelector<HTMLButtonElement>(".actions button")?.click();
  expect(act).toHaveBeenCalledOnce();
  rows[0].click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details")).toBeNull();
});

it.each([
  ["12", "9:05 AM"],
  ["24", "09:05"],
] as const)("pads hours only on a 24-hour clock (%s)", async (time_format, expected) => {
  const { card, hass, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.example": [{ ...trip, start: 32700, end: 32760 }] });
  card.hass = { ...hass, language: "en-US", locale: { time_format } };
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".row time")?.textContent).toContain(expected);
  });
});

it.each([
  ["km", 20000, "1.5 kWh used · 75 Wh/km · 70% to 68%"],
  ["mi", 20000, "1.5 kWh used · 121 Wh/mi · 70% to 68%"],
  ["km", 2414, "1.5 kWh used · 1,500 Wh/km · 70% to 68%"],
])("shows a car trip's battery use in %s after %d m on the odometer", async (length, odometer, expected) => {
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, language: "en", config: { ...hass.config, unit_system: { length } } };
  const drive = { ...trip, energy_kwh: 1.5, battery: [70, 68], odometer_m: odometer };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "device_tracker.car": [drive] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const row = card.renderRoot.querySelector<HTMLButtonElement>(".row");
  expect(row?.querySelector(".badges")).toBeNull();
  row?.click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details .line")?.textContent).toBe(expected);
  // The two levels wrap together or not at all.
  expect(card.renderRoot.querySelector(".details .pair")?.textContent).toBe("70% to 68%");
});

it.each([
  ["a trip with only the battery level", { ...trip, battery: [70, 68] }, "70% to 68%"],
  ["a trip without a distance", { ...trip, distance_m: 0, energy_kwh: 2 }, "2 kWh used"],
  [
    "a trip whose battery level held",
    { ...trip, distance_m: 0, energy_kwh: 2, battery: [70, 70.2] },
    "2 kWh used · 70%",
  ],
  [
    "a charge with the energy added",
    { ...stop, charging_s: 3600, charged_kwh: 15, battery: [50, 70] },
    "15 kWh added in 1 hr · 50% to 70%",
  ],
  ["a charge with only its duration", { ...stop, charging_s: 1800 }, "30 min"],
])("details %s", async (_, segment, expected) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "device_tracker.car": [segment] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  card.renderRoot.querySelector<HTMLButtonElement>(".row")?.click();
  await card.updateComplete;
  expect([...card.renderRoot.querySelectorAll(".details .line")].map((item) => item.textContent)).toContain(expected);
});

it("marks only the stops where the car charged", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "device_tracker.car": [
      { ...stop, charging_s: 600 },
      { ...stop, start: 400, end: 500 },
    ],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const rows = card.renderRoot.querySelectorAll(".row");
  expect(rows[0].querySelector(".badge")?.getAttribute("aria-label")).toBe("Charged here");
  expect(rows[1].querySelector(".badges")).toBeNull();
  const details = async (row: Element) => {
    row.dispatchEvent(new MouseEvent("click"));
    await card.updateComplete;
    return card.renderRoot.querySelector(".details")?.textContent ?? "";
  };
  const [charged, plain] = [await details(rows[0]), await details(rows[1])];
  expect([charged.includes("10 min"), plain.includes("10 min"), plain.length > 0]).toEqual([true, false, true]);
});

function photo(id: string, taken: number, position?: [number, number], video = false) {
  return {
    id,
    taken,
    video,
    link: "http://immich.local:2283/photos/" + id,
    thumbnail: "/immich/owner/" + id + "/thumbnail/image/jpeg?authSig=x",
    ...(position ? { longitude: position[0], latitude: position[1] } : {}),
  };
}

function immich(hass: Hass) {
  return { ...hass, config: { ...hass.config, components: ["route_timeline", "immich"] } };
}

it.each([
  ["the address set on the card", { immich_url: "https://photos.example/" }, "https://photos.example"],
  ["the Immich server address", {}, "http://immich.local:2283"],
  ["the server address instead of a script URL", { immich_url: "javascript:alert(1)//" }, "http://immich.local:2283"],
  ["the server address instead of an empty one", { immich_url: "" }, "http://immich.local:2283"],
])("shows Immich photos near a stop or trip, linked to %s", async (_, config, base) => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const day = 86400 * 100;
  const visit = { ...stop, start: day + 100, end: day + 3700 };
  const ride = { ...trip, start: day + 3700, end: day + 3800 };
  const photos = [
    ...Array.from({ length: 22 }, (_, index) => photo("s" + String(index), day + 200 + index, [1, 2], index === 1)),
    photo("far", day + 300, [5, 5]),
    photo("untagged", day + 3750),
    photo("between-fixes", day + 3760, [1, 1.5]),
    photo("beside-the-road", day + 3770, [1.5, 1.5]),
  ];
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(
      type === "route_timeline/photos"
        ? { photos }
        : { "person.example": [visit, ride, { ...stop, start: day + 3800, end: day + 3900 }] },
    ),
  );
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row .badge")).toHaveLength(2);
  });
  expect(callWS).toHaveBeenCalledWith({
    type: "route_timeline/photos",
    start: new Date(day * 1000).toISOString(),
    end: new Date((day + 86400) * 1000).toISOString(),
  });
  const rows = card.renderRoot.querySelectorAll<HTMLButtonElement>(".row");
  expect([...rows].map((row) => row.querySelector(".badge")?.textContent ?? null)).toEqual(["22", "2", null]);
  // The trip has nothing else to show, and expands once its photos arrive.
  expect(rows[1].getAttribute("aria-expanded")).toBe("false");
  expect(rows[0].querySelector(".badge")?.getAttribute("aria-label")).toBe("Photos: 22");
  rows[0].click();
  await card.updateComplete;
  const links = [...card.renderRoot.querySelectorAll<HTMLAnchorElement>(".photos a")];
  expect(links).toHaveLength(21);
  expect([links[0].href, links[0].title]).toEqual([base + "/photos/s0", "00:03 · Open in Immich"]);
  expect(links[0].querySelector("img")?.getAttribute("src")).toBe(photos[0].thumbnail);
  expect(links.map((link) => link.querySelector("svg") !== null).slice(0, 3)).toEqual([false, true, false]);
  expect([links[20].textContent.trim(), links[20].href, links[20].title]).toEqual([
    "+2",
    base + "/photos/s20",
    "Photos: 2",
  ]);
  rows[1].click();
  await card.updateComplete;
  expect([...card.renderRoot.querySelectorAll<HTMLAnchorElement>(".photos a")].map((link) => link.href)).toEqual([
    base + "/photos/untagged",
    base + "/photos/between-fixes",
  ]);
  const requests = callWS.mock.calls.filter(([request]) => request.type === "route_timeline/photos");
  expect(requests).toHaveLength(1);
});

it("shows each photo once, on a person before a car, nearest, then the tracker configured first", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const day = 86400 * 300;
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(
      type === "route_timeline/photos"
        ? {
            photos: [
              photo("rode", day + 150),
              photo("parked", day + 450, [5, 5]),
              photo("walked", day + 460, [1, 2]),
              photo("first", day + 320),
              photo("nearer", day + 330, [1, 2.0005]),
            ],
          }
        : {
            "person.example": [{ ...stop, start: day + 100, end: day + 600 }],
            "device_tracker.phone": [{ ...stop, center: [1, 2.005], start: day + 300, end: day + 350 }],
            "device_tracker.car": [
              { ...trip, start: day + 100, end: day + 200, riders: ["person.example"] },
              { ...stop, center: [5, 5], start: day + 400, end: day + 500 },
            ],
          },
    ),
  );
  card.setConfig({
    entities: [
      { entity: "device_tracker.phone", name: "Phone" },
      { entity: "device_tracker.car", name: "Car" },
      { entity: "person.example" },
    ],
  });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row .badge")).toHaveLength(3);
  });
  const counts = () =>
    [...card.renderRoot.querySelectorAll(".row")].map((row) => [
      row.querySelector("strong + small")?.textContent,
      row.querySelector(".badge")?.textContent,
    ]);
  expect(counts()).toEqual([
    ["Car", undefined],
    ["Sam", "3"],
    ["Phone", "1"],
    ["Car", "1"],
  ]);
  // Picking one tracker keeps every photo where it was, and leaves out the tracker's name.
  card.renderRoot.querySelector<HTMLButtonElement>('nav [aria-label="Car"]')?.click();
  await card.updateComplete;
  expect(counts()).toEqual([
    [undefined, undefined],
    [undefined, "1"],
  ]);
});

it("asks Immich again after a failure and before thumbnails expire", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const day = 86400 * 400;
  const now = vi.spyOn(Date, "now").mockReturnValue(day * 1000);
  const answers = [Promise.reject(new Error("offline")), Promise.resolve({ photos: [photo("a", day + 150)] })];
  answers[0].catch(() => undefined);
  callWS.mockImplementation(({ type }) =>
    type === "route_timeline/photos"
      ? (answers.shift() ?? Promise.withResolvers<never>().promise)
      : Promise.resolve({ "person.example": [{ ...stop, start: day + 100, end: day + 200 }] }),
  );
  const asked = () => callWS.mock.calls.filter(([request]) => request.type === "route_timeline/photos").length;
  card.setConfig({});
  await vi.waitFor(() => {
    expect(asked()).toBe(1);
  });
  const row = card.renderRoot.querySelector<HTMLButtonElement>(".row");
  now.mockReturnValue(day * 1000 + 60_000);
  row?.click();
  await card.updateComplete;
  expect(asked()).toBe(1);
  now.mockReturnValue(day * 1000 + 6 * 60_000);
  row?.click();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".row .badge")?.textContent).toBe("1");
  });
  now.mockReturnValue(day * 1000 + 13 * 3600_000);
  row?.click();
  await card.updateComplete;
  expect([asked(), card.renderRoot.querySelector(".row .badge")?.textContent]).toEqual([3, "1"]);
  now.mockRestore();
});

it.each([
  ["turned off on the card", { immich: false }, ["route_timeline", "immich"]],
  ["missing from Home Assistant", {}, ["route_timeline"]],
])("leaves photos out when Immich is %s", async (_, config, components) => {
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, config: { ...hass.config, components } };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [{ ...stop, start: 7 }] });
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect(callWS.mock.calls.some(([request]) => request.type === "route_timeline/photos")).toBe(false);
});

it("ignores photos for a range the card has left", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const day = Date.parse("2020-02-15") / 1000;
  const early = Promise.withResolvers<unknown>();
  const starts: Partial<Record<string, number>> = { "2020-02-15": day + 100, "2020-02-14": day - 86300 };
  callWS.mockImplementation(({ type, date }) => {
    if (type === "route_timeline/photos") {
      const asked = callWS.mock.calls.filter(([request]) => request.type === type).length;
      return asked === 2 ? early.promise : Promise.withResolvers<never>().promise;
    }
    const start = starts[String(date)] ?? 100;
    return Promise.resolve({ "person.example": [{ ...stop, start, end: start + 60 }] });
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  card.renderRoot
    .querySelectorAll("route-timeline-month")[0]
    .dispatchEvent(new CustomEvent("select", { detail: "2020-02-15" }));
  await vi.waitFor(() => {
    expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/photos")).toHaveLength(2);
  });
  card.renderRoot.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.click();
  await vi.waitFor(() => {
    expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/photos")).toHaveLength(3);
  });
  early.resolve({ photos: [photo("old", day + 120)] });
  await early.promise;
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".badges")).toBeNull();
});

it("keeps rows plain when Immich does not answer", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const photos = Promise.withResolvers<never>();
  callWS.mockImplementation(({ type }) =>
    type === "route_timeline/photos"
      ? photos.promise
      : Promise.resolve({ "person.example": [{ ...stop, start: 86400 * 200, end: 86400 * 200 + 10 }] }),
  );
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  photos.reject(new Error("not_found"));
  card.renderRoot.querySelector<HTMLButtonElement>(".row")?.click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".badges")).toBeNull();
  expect(card.renderRoot.querySelector(".photos")).toBeNull();
});

async function menu(card: ReturnType<typeof setup>["card"]) {
  card.renderRoot.querySelector<HTMLButtonElement>(".options button")?.click();
  await card.updateComplete;
  return [...card.renderRoot.querySelectorAll<HTMLElement>('#options [aria-labelledby="layers"] > *')];
}

it("draws recorded positions as a heatmap and as accuracy circles of the selected trip", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ satellite: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      trip,
      stop,
      { ...trip, start: 400, end: 410, path: [[3, 0]], times: undefined, accuracy: undefined },
    ],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(3);
  });
  map.load();
  expect(map.positions).toHaveBeenLastCalledWith({ type: "FeatureCollection", features: [] });
  expect(map.layout).not.toHaveBeenCalledWith("imagery", "visibility", "visible");
  const items = await menu(card);
  expect(items.map((item) => item.textContent.trim())).toEqual(["Map layers", "Heatmap", "GPS points"]);
  items[1].click();
  expect(map.layout).toHaveBeenCalledWith("heat", "visibility", "visible");
  const drawn = (name: string) =>
    (map.positions.mock.calls.at(-1)?.[0].features ?? []).map(({ properties }): unknown => properties?.[name]);
  const tenSeconds = Math.log2(1 + 10 / 600);
  expect(drawn("weight")).toEqual([Math.log2(1.5), 0, tenSeconds, tenSeconds]);
  const [, near, far, unknown] = drawn("scale") as number[];
  expect(unknown).toBe(0);
  expect(far / near).toBeCloseTo((4 * Math.cos(Math.PI / 180)) / Math.cos(Math.PI / 90), 9);
  await card.updateComplete;
  card.renderRoot.querySelectorAll<HTMLElement>("#options button")[1].click();
  expect(map.layout).toHaveBeenCalledWith("fixes", "visibility", "visible");
  expect(JSON.parse(localStorage.getItem(layersKey) ?? "")).toEqual({
    satellite: true,
    heatmap: true,
    points: true,
  });
  card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[2].click();
  expect(drawn("shown")).toEqual([undefined, false, false, true]);
});

it("weighs a stay that midnight splits as the one stay it is on the heatmap", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ heatmap: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...stop, start: 86400, end: 87000 },
      { ...stop, start: 86100, end: 86400 },
    ],
    "device_tracker.car": [{ ...stop, start: 86100, end: 86400 }],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(3);
  });
  map.load();
  const weights = (map.positions.mock.calls.at(-1)?.[0].features ?? []).map(
    ({ properties }): unknown => properties?.weight,
  );
  expect(weights).toEqual([Math.log2(1 + 900 / 600), Math.log2(1 + 300 / 600)]);
});

it("draws the routes even when an optional layer fails", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ points: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.positions.mockImplementationOnce(() => {
    throw new Error("Layer failed");
  });
  expect(() => {
    map.load();
  }).toThrow("Layer failed");
  expect(map.data).toHaveBeenCalled();
});

it("sizes accuracy circles in meters and skips positions of unknown accuracy", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ points: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  const [first] = (map.positions.mock.calls.at(-1)?.[0].features ?? []).map(
    ({ properties }): unknown => properties?.scale,
  );
  // 5 m at latitude 1° spans this many pixels at zoom 0, where the world is 512 pixels wide.
  expect(first).toBeCloseTo((5 * 512) / (40075016.686 * Math.cos(Math.PI / 180)), 12);
  const spec = map.layer.mock.calls.find(([{ id }]) => id === "accuracy")?.[0];
  const circle = featureFilter(spec?.filter as FilterSpecification, "filter");
  const drawn = (scale: number) => circle.filter({ zoom: 10 }, { type: 1, properties: { scale, shown: true } });
  expect([drawn(0), drawn(first as number)]).toEqual([false, true]);
});

it("leaves a ride in a tracked car to the car on the heatmap", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ heatmap: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [{ ...trip, vehicle: "device_tracker.car" }],
    "device_tracker.car": [trip],
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  const weights = (map.positions.mock.calls.at(-1)?.[0].features ?? []).map(
    ({ properties }): unknown => properties?.weight,
  );
  expect(weights).toEqual([0, 0, 0, Math.log2(1 + 10 / 600)]);
});

it("exports the selected trip, the day or the range as GPX and GeoJSON", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout"], shouldAdvanceTime: true });
  vi.setSystemTime(new Date("1970-01-02T12:00:00Z"));
  const blobs: Blob[] = [];
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: (blob: Blob) => (blobs.push(blob), "blob:demo"), revokeObjectURL: revoke }),
  );
  const files = downloads();
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockImplementation(({ date }) =>
    Promise.resolve({
      "person.example":
        date === "1970-01-01"
          ? [
              { ...trip, activity: "Walking" },
              { ...stop, zone: "Park" },
            ]
          : [],
    }),
  );
  card.setConfig({ days: 2 });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const exporting = async () => {
    card.renderRoot.querySelector<HTMLButtonElement>(".options > button")?.click();
    await card.updateComplete;
    const group = card.renderRoot.querySelector('[aria-labelledby="export"]');
    return group;
  };
  const range = await exporting();
  expect(range?.querySelector("h4")?.textContent).toBe("Export 2 days");
  range?.querySelectorAll<HTMLButtonElement>("button")[1].click();
  await vi.waitFor(() => {
    expect(files).toHaveLength(1);
  });
  expect(card.renderRoot.querySelector("#options")).toBeNull();
  // Like Home Assistant's own downloads: a hidden link, clicked while on the page, its URL kept for the companion apps.
  expect(files[0]).toEqual({ name: "route-timeline-1970-01-01_1970-01-02.geojson", hidden: true, attached: true });
  expect([document.querySelector("a"), revoke.mock.calls.length]).toEqual([null, 0]);
  vi.advanceTimersByTime(10_000);
  expect(revoke).toHaveBeenCalledWith("blob:demo");
  expect(JSON.parse(await blobs[0].text())).toEqual({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {
          tracker: "Sam",
          start: "1970-01-01T00:00:10.000Z",
          end: "1970-01-01T00:00:20.000Z",
          name: "Walking",
          desc: "Sam",
          activity: "Walking",
          distance_m: 1000,
          coordinateProperties: { times: ["1970-01-01T00:00:10.000Z", "1970-01-01T00:00:20.000Z"] },
        },
        geometry: { type: "LineString", coordinates: trip.path },
      },
      {
        type: "Feature",
        properties: {
          tracker: "Sam",
          start: "1970-01-01T00:00:20.000Z",
          end: "1970-01-01T00:05:20.000Z",
          name: "Park",
          desc: "Sam",
        },
        geometry: { type: "Point", coordinates: [1, 2] },
      },
    ],
  });
  card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[1].click();
  (await exporting())?.querySelectorAll<HTMLButtonElement>("button")[0].click();
  await vi.waitFor(() => {
    expect(files).toHaveLength(2);
  });
  // happy-dom cannot build the GPX document, so check what the writer receives; the browser test reads a real file.
  expect(gpx.mock.calls[0][0].features.map(({ geometry }) => geometry)).toEqual([
    {
      type: "LineString",
      coordinates: [
        [1, 1, undefined, "1970-01-01T00:00:10.000Z"],
        [1, 2, undefined, "1970-01-01T00:00:20.000Z"],
      ],
    },
    { type: "Point", coordinates: [1, 2, undefined, "1970-01-01T00:00:20.000Z"] },
  ]);
  expect(gpx.mock.calls[0][1]).toEqual({
    creator: "Route Timeline",
    metadata: { name: "route-timeline-1970-01-01_1970-01-02" },
  });
  expect(await blobs[1].text()).toBe("<gpx/>");
  card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[0].click();
  await card.updateComplete;
  expect((await exporting())?.querySelector("h4")?.textContent).toBe("Export trip");
  card.renderRoot.querySelector<HTMLButtonElement>('[aria-labelledby="export"] button')?.click();
  await vi.waitFor(() => {
    expect(files).toHaveLength(3);
  });
  expect(blobs[2].type).toBe("application/gpx+xml");
  card.renderRoot.querySelector<HTMLButtonElement>("header button[aria-label='Next day']")?.click();
  card.setConfig({ days: 1 });
  await card.updateComplete;
  expect(files.map(({ name }) => name)).toEqual([
    "route-timeline-1970-01-01_1970-01-02.geojson",
    "route-timeline-1970-01-01_1970-01-02.gpx",
    "route-timeline-1970-01-01-0000.gpx",
  ]);
});

function downloads() {
  const files: { name: string; hidden: boolean; attached: boolean }[] = [];
  const record = ({ target }: Event) => {
    if (target instanceof HTMLAnchorElement)
      files.push({ name: target.download, hidden: target.style.display === "none", attached: target.isConnected });
  };
  document.addEventListener("click", record, { capture: true });
  onTestFinished(() => {
    document.removeEventListener("click", record, { capture: true });
  });
  return files;
}

it("names exported stops as the timeline does, in time order, with a stay across midnight whole", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("1970-01-02T12:00:00Z"));
  const blobs: Blob[] = [];
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: (blob: Blob) => (blobs.push(blob), "blob:demo"), revokeObjectURL: vi.fn() }),
  );
  downloads();
  const { card, callWS } = setup();
  const day = 86400;
  callWS.mockImplementation(({ type, date, latitude }) => {
    if (type === "map_tiles/access_token") return Promise.resolve({ token: "demo" });
    if (type === "google_places/nearby") return Promise.resolve(latitude === 5 ? { name: "Gallery" } : null);
    return Promise.resolve(
      date === "1970-01-01"
        ? {
            "person.example": [
              { ...stop, zone: "Gym", place: "Cafe", start: 0, end: 10 },
              trip,
              { ...stop, place: "Cafe", center: [5, 5], start: 20, end: 300 },
              { ...trip, start: 300, end: 330, times: undefined },
              { ...stop, place: "Cafe", start: 330, end: day },
            ],
            "device_tracker.car": [{ ...stop, place: null, center: [9, 9], start: 15, end: 25 }],
          }
        : { "person.example": [{ ...stop, place: "Cafe", start: day, end: day + 600 }] },
    );
  });
  card.setConfig({ days: 2, google_places: true });
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Gallery");
  });
  card.renderRoot.querySelector<HTMLButtonElement>(".options > button")?.click();
  await card.updateComplete;
  card.renderRoot.querySelectorAll<HTMLButtonElement>('[aria-labelledby="export"] button')[1].click();
  await vi.waitFor(() => {
    expect(blobs).toHaveLength(1);
  });
  const { features } = JSON.parse(await blobs[0].text()) as FeatureCollection;
  // A zone names a stop before a looked-up place, which comes before the recorded name; a stop without any says so.
  expect(features.map(({ properties }): unknown[] => [properties?.name, properties?.desc, properties?.start])).toEqual([
    ["Gym", "Sam", "1970-01-01T00:00:00.000Z"],
    ["Trip", "Sam", "1970-01-01T00:00:10.000Z"],
    ["Stop", "device_tracker.car", "1970-01-01T00:00:15.000Z"],
    ["Gallery", "Sam", "1970-01-01T00:00:20.000Z"],
    ["Cafe", "Sam", "1970-01-01T00:05:30.000Z"],
  ]);
  expect(features.at(-1)?.properties?.end).toBe("1970-01-02T00:10:00.000Z");
});

it.each([
  ["one day", { "person.example": [trip] }, "Export day"],
  ["a backend without point times", { "person.example": [{ ...trip, times: undefined }] }, undefined],
])("titles or hides the export for %s", async (_, tracks, heading) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue(tracks);
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  card.renderRoot.querySelector<HTMLButtonElement>(".options > button")?.click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector('[aria-labelledby="export"] h4')?.textContent).toBe(heading);
});

it("restores the remembered layers", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({ satellite_tile_url: "https://example.test/{z}/{x}/{y}" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const items = await menu(card);
  expect(items.map((item) => item.getAttribute("aria-pressed"))).toEqual([null, "false", "false", "false"]);
  localStorage.setItem(layersKey, JSON.stringify({ points: true }));
  card.remove();
  const again = setup();
  again.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  again.card.setConfig({});
  await vi.waitFor(() => {
    expect(again.card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  map.load();
  expect(map.layout).toHaveBeenCalledWith("fixes", "visibility", "visible");
  expect(map.layout).toHaveBeenCalledWith("heat", "visibility", "none");
});

it("keeps each card's layers apart and survives a broken saved value", async () => {
  localStorage.setItem(layersKey, "{");
  const first = setup();
  first.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  first.card.setConfig({});
  await first.card.updateComplete;
  const second = setup();
  second.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  second.card.setConfig({ title: "Car", entities: [{ entity: "person.example" }] });
  await second.card.updateComplete;
  (await menu(first.card))[1].click();
  // The same card on another view turned on GPS points meanwhile, which this toggle must keep.
  localStorage.setItem(layersKey, JSON.stringify({ points: true }));
  (await menu(second.card))[2].click();
  first.card.renderRoot.querySelectorAll<HTMLButtonElement>("#options button")[0].click();
  expect(
    Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith("route-timeline-layers"))
        .map((key) => [key, JSON.parse(localStorage.getItem(key) ?? "")]),
    ),
  ).toEqual({
    [layersKey]: { satellite: false, heatmap: false, points: true },
    'route-timeline-layers:["Car",["person.example"]]': { satellite: false, heatmap: false, points: true },
  });
});

it("does not hide a storage the browser refuses to read", () => {
  const { card } = setup();
  const blocked = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
    throw new DOMException("Blocked", "SecurityError");
  });
  expect(() => {
    card.setConfig({});
  }).toThrow("Blocked");
  blocked.mockRestore();
});

it.each([
  ["Escape inside the card", "keydown", "Escape", "card", false],
  ["Escape in another card", "keydown", "Escape", "other", true],
  ["another key inside the card", "keydown", "Tab", "card", true],
  ["a press inside the menu", "pointerdown", "", "menu", true],
  ["a press elsewhere in the card", "pointerdown", "", "card", false],
  ["a press in another card's menu", "pointerdown", "", "other", false],
])("handles %s", async (_, type, key, where, open) => {
  const first = setup();
  first.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  first.card.setConfig({});
  const second = setup();
  second.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  second.card.setConfig({});
  await Promise.all([first.card.updateComplete, second.card.updateComplete]);
  await menu(second.card);
  await menu(first.card);
  const targets = {
    card: first.card.renderRoot.querySelectorAll("header")[0],
    menu: first.card.renderRoot.querySelectorAll("#options h4")[0],
    other: second.card.renderRoot.querySelectorAll("#options h4")[0],
  };
  const init = { bubbles: true, composed: true, key };
  targets[where as keyof typeof targets].dispatchEvent(
    type === "keydown" ? new KeyboardEvent(type, init) : new PointerEvent(type, init),
  );
  await first.card.updateComplete;
  expect(Boolean(first.card.renderRoot.querySelector("#options"))).toBe(open);
});

it("announces the layers as a labeled disclosure of pressed toggles", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.setConfig({});
  await card.updateComplete;
  const trigger = card.renderRoot.querySelectorAll<HTMLButtonElement>(".options > button")[0];
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  const [heading, heatmap] = await menu(card);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const panel = card.renderRoot.querySelectorAll("#options")[0];
  const group = card.renderRoot.querySelectorAll("#options > div")[0];
  expect([trigger.getAttribute("aria-controls"), group.getAttribute("role")]).toEqual([panel.id, "group"]);
  expect(group.getAttribute("aria-labelledby")).toBe(heading.id);
  expect(heatmap.getAttribute("aria-pressed")).toBe("false");
  heatmap.click();
  await card.updateComplete;
  expect(card.renderRoot.querySelectorAll("#options button")[0].getAttribute("aria-pressed")).toBe("true");
});

it("forgets an open menu when the card leaves the page", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.setConfig({});
  await card.updateComplete;
  await menu(card);
  card.remove();
  document.body.append(card);
  await card.updateComplete;
  expect(card.renderRoot.querySelector("#options")).toBeNull();
});

it("returns focus to the ⋮ button on Escape and closes when focus leaves", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({});
  card.setConfig({});
  await card.updateComplete;
  await menu(card);
  const trigger = card.renderRoot.querySelectorAll<HTMLButtonElement>(".options > button")[0];
  card.renderRoot
    .querySelectorAll("#options")[0]
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
  await card.updateComplete;
  expect(card.shadowRoot?.activeElement).toBe(trigger);
  // The panel itself takes focus when its heading or padding is pressed, which keeps it open.
  await menu(card);
  const panel = card.renderRoot.querySelectorAll<HTMLElement>("#options")[0];
  expect(panel.getAttribute("tabindex")).toBe("-1");
  trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: panel }));
  await card.updateComplete;
  expect(card.renderRoot.querySelector("#options")).not.toBeNull();
  trigger.click();
  await card.updateComplete;
  const [, heatmap] = await menu(card);
  heatmap.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: trigger }));
  await card.updateComplete;
  expect(card.renderRoot.querySelector("#options")).not.toBeNull();
  trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
  await card.updateComplete;
  expect(card.renderRoot.querySelector("#options")).toBeNull();
  // Focus leaving the page entirely has no related target.
  await menu(card);
  trigger.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  await card.updateComplete;
  expect(card.renderRoot.querySelector("#options")).toBeNull();
});

it("lists a shared drive once, on the rider, with the car's riders and energy", async () => {
  const { card, hass, callWS } = setup();
  hass.states["person.lisa"] = { attributes: { friendly_name: "Lisa" } };
  const drive = {
    ...trip,
    riders: ["person.example", "person.lisa", "person.gone"],
    energy_kwh: 1.5,
    battery: [70, 68],
  };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "device_tracker.car": [drive, { ...stop, center: [3, 3], start: 20, end: 30 }, { ...trip, start: 30, end: 40 }],
    "person.example": [
      { ...trip, start: 5, end: 12, activity: "Walking", vehicle: "device_tracker.car" },
      { ...trip, start: 12, end: 20, vehicle: "device_tracker.car" },
      { ...stop, start: 20, end: 320 },
    ],
  });
  card.setConfig({
    entities: [
      { entity: "person.example", name: "Sam B" },
      { entity: "device_tracker.car", name: "Car" },
    ],
  });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row").length).toBeGreaterThan(1);
  });
  const rows = () => [...card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")];
  const lines = async (row: HTMLButtonElement) => {
    row.click();
    await card.updateComplete;
    return [...card.renderRoot.querySelectorAll(".details .line")].map((line) => line.textContent.trim());
  };
  expect(rows().map((row) => row.querySelector("strong + small")?.textContent)).toEqual([
    "Sam B · Car",
    "Sam B · Car",
    "Sam B",
    "Car",
  ]);
  // The longer leg of the ride carries the car's drive; the walk to the car only names it, and keeps what the phone saw.
  expect(await lines(rows()[0])).toEqual(["Reported as Walking"]);
  const ride = await lines(rows()[1]);
  // The car's drive stays out of the list, so the ride says how far the car went and leads to it.
  expect(ride).toEqual(["Car drove 1 km", "With Lisa and person.gone", "1.5 kWh used · 1,500 Wh/km · 70% to 68%"]);
  // Picking the rider alone keeps the car's drive on the ride.
  card.renderRoot.querySelector<HTMLButtonElement>('nav [aria-label="Sam B"]')?.click();
  await card.updateComplete;
  expect(await lines(rows()[1])).toEqual(ride);
  find(card.renderRoot, ".details .actions button").dispatchEvent(new MouseEvent("click"));
  await card.updateComplete;
  expect([
    card.renderRoot.querySelector('nav [aria-pressed="true"]')?.getAttribute("aria-label"),
    rows().map((row) => row.getAttribute("aria-pressed")),
  ]).toEqual(["Car", ["true", "false", "false"]]);
  expect(card.renderRoot.querySelector(".details .line")?.textContent.trim()).toBe("With Sam B, Lisa, and person.gone");
  expect(await lines(rows()[2])).toEqual([]);
});

it("hands a shared drive's photos and parking stop to the rider", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  const day = 86400 * 500;
  const drive = {
    ...trip,
    start: day + 10,
    end: day + 20,
    path: [
      [5, 5],
      [5, 6],
    ],
    riders: ["person.example"],
  };
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(
      type === "route_timeline/photos"
        ? { photos: [photo("window", day + 15, [5, 5.5])] }
        : {
            "person.example": [
              { ...trip, start: day + 10, end: day + 20, vehicle: "device_tracker.car" },
              { ...stop, place: "Shop", start: day + 20, end: day + 400 },
            ],
            "device_tracker.car": [drive, { ...stop, place: "Shop", start: day + 20, end: day + 300 }],
          },
    ),
  );
  card.setConfig({
    summary: "expanded",
    entities: [{ entity: "person.example" }, { entity: "device_tracker.car", name: "Car" }],
  });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row .badge")).toHaveLength(1);
  });
  const rows = [...card.renderRoot.querySelectorAll(".row")];
  // The photo was taken from the car's route, far from the phone's, and still shows on the ride.
  expect(
    rows.map((row) => [row.querySelector("strong")?.textContent, row.querySelector(".badge")?.textContent]),
  ).toEqual([
    ["Driving", "1"],
    ["Shop", undefined],
  ]);
  const [, car] = card.renderRoot.querySelectorAll(".totals");
  (find(car, ".places button") as HTMLButtonElement).click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector('.row[aria-pressed="true"] strong')?.textContent).toBe("Shop");
  // With no one else aboard, the ride still names the car's drive.
  (rows[0] as HTMLButtonElement).click();
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".details .line")?.textContent.trim()).toBe("Car drove 1 km");
});

it("totals a car's group with the drives its riders' trips stand for", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [{ ...trip, vehicle: "device_tracker.car" }],
    "device_tracker.car": [
      { ...trip, distance_m: 1200, riders: ["person.example"] },
      { ...trip, start: 400, end: 500 },
    ],
  });
  card.setConfig({ group_by_tracker: true });
  await vi.waitFor(() => {
    expect(
      [...card.renderRoot.querySelectorAll("h3")].map((heading) => heading.textContent.replace(/\s+/g, "")),
    ).toEqual(["Sam1km", "device_tracker.car2.2km"]);
  });
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
});

it("selects a place's stop for the tracker whose summary lists it", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [{ ...stop, place: "Shop" }],
    "person.other": [{ ...stop, place: "Shop" }],
  });
  card.setConfig({ summary: "expanded" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".totals")).toHaveLength(2);
  });
  (find(card.renderRoot.querySelectorAll(".totals")[1], ".places button") as HTMLButtonElement).click();
  await card.updateComplete;
  expect([...card.renderRoot.querySelectorAll(".row")].map((row) => row.getAttribute("aria-pressed"))).toEqual([
    "false",
    "true",
  ]);
});

it("adds up distance per tracker, since a person and their car record the same drive", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [trip, stop],
    "device_tracker.car": [
      { ...trip, distance_m: 1200 },
      { ...stop, start: 20, end: 30 },
    ],
  });
  card.setConfig({});
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(4);
  });
  // One day shows its distances in the summary row; the last figure stands in for the others on a narrow card.
  const header = () => root.querySelector(".summary > button")?.textContent.replace(/\s+/g, " ").trim();
  expect(header()).toBe("Summary1 km1.2 km1.2 km");
  expect([...root.querySelectorAll(".distances .tracker")].map((figure) => figure.getAttribute("title"))).toEqual([
    "Sam",
    "device_tracker.car",
  ]);
  expect(root.querySelector(".distances .largest")?.textContent).toBe("1.2 km");
  root.querySelectorAll<HTMLButtonElement>("nav button")[2].click();
  await card.updateComplete;
  expect(header()).toBe("Summary1.2 km");
  expect(root.querySelectorAll(".distances :is(.tracker, .largest)")).toHaveLength(0);
  root.querySelectorAll<HTMLButtonElement>("nav button")[0].click();
  card.setConfig({ group_by_tracker: true });
  await vi.waitFor(() => {
    expect([...root.querySelectorAll("h3")].map((heading) => heading.textContent.replace(/\s+/g, ""))).toEqual([
      "Sam1km",
      "device_tracker.car1.2km",
    ]);
  });
  expect(root.querySelector(".distances")?.textContent.trim()).toBe("");
});

const day = 86400;
const home = { center: [1, 1] as [number, number], zone: "Home", place: null };
const office = { center: [2, 2] as [number, number], zone: null, place: "Office", place_id: "office" };
const drive = (start: number, end: number, activity: string | null, distance_m: number) => ({
  start,
  end,
  path: [
    [1, 1],
    [2, 2],
  ],
  times: [0, end - start],
  accuracy: [5, 5],
  distance_m,
  activity,
});

it("summarizes trips, time at home and places for the range, per tracker", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("1970-01-02T12:00:00Z"));
  const { card, hass, callWS } = setup();
  hass.states["zone.home"] = { attributes: { friendly_name: "Home" } };
  const segments = [
    { ...home, start: 0, end: 3600 },
    drive(3600, 4200, "Driving", 10000),
    drive(4200, 4500, "Walking", 500),
    { ...office, start: 4500, end: day },
    { ...office, start: day, end: day + 3600 },
    drive(day + 3600, day + 4200, null, 9000),
    // Half a minute without data is too short to show.
    { ...home, start: day + 4230, end: day + 7830 },
    { ...office, start: day + 7830, end: day + 15030 },
  ];
  callWS.mockResolvedValueOnce({ token: "demo" }).mockImplementation(({ date }) => {
    const second = date === "1970-01-02";
    return Promise.resolve({
      "person.example": segments.filter(({ start }) => second === start >= day),
      "device_tracker.car": second ? [] : [drive(3600, 4200, "Driving", 10100)],
    });
  });
  card.setConfig({ days: 2 });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".row")).toHaveLength(9);
  });
  expect(root.querySelector(".summary button")?.getAttribute("aria-expanded")).toBe("false");
  expect(root.querySelector(".totals")).toBeNull();
  root.querySelector<HTMLButtonElement>(".summary button")?.click();
  await card.updateComplete;
  const [person, car] = root.querySelectorAll(".totals");
  const text = (element: Element | null | undefined) => element?.textContent.replace(/\s+/g, " ").trim();
  expect(text(person.querySelector("h4"))).toBe("Sam");
  expect([...person.querySelectorAll("dl div")].map(text)).toEqual([
    "Distance 19.5 km",
    "Trips 2",
    "Stops 4",
    "At home 2 hr",
    "Away 1 day 2 hr",
  ]);
  expect([...person.querySelectorAll(".activities li")].map(text)).toEqual([
    "Driving 10 km · 10 min",
    "Trip 9 km · 10 min",
    "Walking 0.5 km · 5 min",
  ]);
  expect(person.querySelectorAll(".bar span")).toHaveLength(3);
  expect([...person.querySelectorAll(".places li")].map(text)).toEqual([
    "Office 2× · 1 day 1 hr total · 12 hr 53 min average · last Jan 2, 02:10",
  ]);
  person.querySelector<HTMLButtonElement>(".places button")?.click();
  await card.updateComplete;
  const selected = root.querySelector('.row[aria-pressed="true"]');
  expect([text(selected?.querySelector("strong")), text(selected?.querySelector("time"))]).toEqual([
    "Office",
    "02:1004:10",
  ]);
  // The half of the first stay after midnight has no earlier stay of its own to point back to.
  const [, , , , , afterMidnight] = root.querySelectorAll<HTMLButtonElement>(".row");
  afterMidnight.click();
  await card.updateComplete;
  expect(text(root.querySelector(".details .line"))).toBe("Visit 1 of 2, 12 hr 53 min on average");
  expect([...car.querySelectorAll("dl div")].map(text)).toEqual([
    "Distance 10.1 km",
    "Trips 1",
    "Stops 0",
    "At home 0 min",
    "Away 10 min",
  ]);
  expect([car.querySelector(".places"), car.querySelector(".bar"), car.querySelector(".activities")]).toEqual([
    null,
    null,
    null,
  ]);
});

it("keeps another zone and the gaps without data apart from home and away", async () => {
  const { card, hass, callWS } = setup();
  hass.states["zone.home"] = { attributes: { friendly_name: "Home" } };
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "person.example": [
      { ...home, start: 0, end: 3600 },
      { ...home, zone: "Gym", start: 3600, end: 7200 },
      { ...home, start: 7200 + day, end: 7200 + day + 3600 },
    ],
  });
  card.setConfig({ summary: "expanded" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".totals dl div")).toHaveLength(6);
  });
  expect(
    [...card.renderRoot.querySelectorAll(".totals dl div")].map((figure) =>
      figure.textContent.replace(/\s+/g, " ").trim(),
    ),
  ).toEqual(["Distance 0 km", "Trips 0", "Stops 3", "At home 2 hr", "Away 1 hr", "No data 1 day"]);
});

it("opens the summary as configured, lists the top named places first and leaves out home time without a home zone", async () => {
  const { card, callWS } = setup();
  const places = Array.from({ length: 7 }, (_, index) => ({
    start: index * 1000,
    end: index * 1000 + 100 * (index + 1),
    center: [index, index],
    zone: null,
    place: index ? "Place " + String(index) : null,
  }));
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": places });
  card.setConfig({ summary: "expanded" });
  const root = card.renderRoot;
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".places li")).toHaveLength(3);
  });
  expect(root.querySelector(".places small")?.textContent.replace(/\s+/g, " ").trim()).toBe(
    "12 min · last Jan 1, 01:40",
  );
  expect(root.querySelector(".totals h4")).toBeNull();
  expect(root.querySelector(".bar")).toBeNull();
  expect([...root.querySelectorAll(".totals dt")].map((term) => term.textContent)).toEqual([
    "Distance",
    "Trips",
    "Stops",
    "No data",
  ]);
  expect(root.querySelector(".places strong")?.textContent).toBe("Place 6");
  root.querySelector<HTMLButtonElement>(".more")?.click();
  await card.updateComplete;
  expect([...root.querySelectorAll(".places strong")].map((name) => name.textContent)).toEqual([
    "Place 6",
    "Place 5",
    "Place 4",
    "Place 3",
    "Place 2",
    "Place 1",
  ]);
  expect(root.querySelector(".more")).toBeNull();
  root.querySelector<HTMLButtonElement>("header button[aria-label='Previous day']")?.click();
  await vi.waitFor(() => {
    expect(root.querySelectorAll(".places li")).toHaveLength(3);
  });
});

it("keeps the archive note of one day when the summary is hidden and nothing moved", async () => {
  const { card, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.example": [{ ...stop, archived: "stale" }] });
  card.setConfig({ summary: "hidden" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".summary")?.textContent.trim()).toBe("Computed with older settings");
  });
});

it.each([
  ["hidden", { summary: "hidden" }, { "person.example": [stop] }],
  ["empty", {}, {}],
  ["hidden with the distances grouped", { summary: "hidden", group_by_tracker: true }, { "person.example": [trip] }],
] as const)("leaves the summary out when %s", async (_, config, tracks) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue(tracks);
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("section")).not.toBeNull();
  });
  await card.updateComplete;
  expect(card.renderRoot.querySelector(".summary")).toBeNull();
});

it("marks days with movement in the month picker and moves between months", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockImplementation((request) => {
    if (request.type === "map_tiles/access_token") return Promise.resolve({ token: "demo" });
    if (request.type !== "route_timeline/summary")
      return Promise.resolve({ "person.example": [trip], "person.car": [trip] });
    return Promise.resolve({
      [String(request.start)]: { "person.example": { distance_m: 0, trips: 0, stays: 1 } },
      "2025-03-04": {
        "person.example": { distance_m: 12400, trips: 2, stays: 3 },
        "person.car": { distance_m: 15000, trips: 2, stays: 2 },
        "person.hidden": { distance_m: 90000, trips: 1, stays: 1 },
      },
      "2025-03-05": { "person.example": { distance_m: 700, trips: 1, stays: 1 } },
    });
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  const month = picker(card);
  const trigger = month.renderRoot.querySelector<HTMLButtonElement>(".trigger");
  expect(trigger?.textContent.trim()).toBe("Wed, Mar 12, 2025");
  trigger?.click();
  await vi.waitFor(() => {
    expect(month.renderRoot.querySelectorAll(".moved")).toHaveLength(2);
  });
  const summaries = () => callWS.mock.calls.filter(([request]) => request.type === "route_timeline/summary");
  // The weeks after today hold nothing to pick, so the grid stops with the week of today.
  expect(summaries()[0][0]).toEqual({ type: "route_timeline/summary", start: "2025-02-23", end: "2025-03-15" });
  const cells = [...month.renderRoot.querySelectorAll<HTMLButtonElement>(".grid button")];
  expect(month.renderRoot.querySelector("header span")?.textContent).toBe("March 2025");
  expect([...month.renderRoot.querySelectorAll("abbr")].map((day) => day.textContent)).toEqual([
    "S",
    "M",
    "T",
    "W",
    "T",
    "F",
    "S",
  ]);
  const fourth = cells.find((cell) => cell.getAttribute("aria-label")?.startsWith("Tue, Mar 4"));
  expect(fourth?.getAttribute("aria-label")).toBe("Tue, Mar 4, 2025, 15 km");
  expect(fourth?.querySelector("small")?.textContent).toBe("15");
  expect(cells.find((cell) => cell.classList.contains("moved") && cell !== fourth)?.textContent).toContain("0.7");
  expect(cells[0].classList.contains("outside")).toBe(true);
  expect(cells.find((cell) => cell.getAttribute("aria-pressed") === "true")?.textContent).toContain("12");
  expect(cells.at(-1)?.disabled).toBe(true);
  const [previous, next] = month.renderRoot.querySelectorAll<HTMLButtonElement>("header button");
  expect(next.disabled).toBe(true);
  previous.click();
  await vi.waitFor(() => {
    expect(summaries()).toHaveLength(2);
  });
  expect(summaries()[1][0]).toMatchObject({ start: "2025-01-26", end: "2025-03-08" });
  next.click();
  // Today's month is asked again, since the trackers keep moving.
  await vi.waitFor(() => {
    expect(summaries()).toHaveLength(3);
  });
  previous.click();
  await month.updateComplete;
  expect(summaries()).toHaveLength(3);
  next.click();
  await month.updateComplete;
  month.renderRoot.querySelectorAll<HTMLButtonElement>(".grid button")[10].click();
  await vi.waitFor(() => {
    expect(picker(card).value).toBe("2025-03-05");
  });
  await month.updateComplete;
  expect(month.shadowRoot?.activeElement).toBe(trigger);
  expect(month.renderRoot.querySelector('[role="dialog"]')).toBeNull();
  card.renderRoot.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  await card.updateComplete;
  trigger?.click();
  await vi.waitFor(() => {
    expect(month.renderRoot.querySelector(".moved")?.getAttribute("aria-label")).toBe("Tue, Mar 4, 2025, 12.4 km");
  });
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  month.renderRoot
    .querySelector("header")
    ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
  await month.updateComplete;
  expect(month.renderRoot.querySelector('[role="dialog"]')).not.toBeNull();
  find(month.renderRoot, "header").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
  );
  await month.updateComplete;
  await month.updateComplete;
  expect(month.renderRoot.querySelector('[role="dialog"]')).toBeNull();
  expect(month.shadowRoot?.activeElement).toBe(trigger);
  trigger?.click();
  await month.updateComplete;
  expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  card.remove();
  document.body.append(month);
  await month.updateComplete;
  expect(trigger?.getAttribute("aria-expanded")).toBe("false");
});

it.each([
  ["an older backend", { code: "unknown_command" }, 1],
  ["a failed request", { code: "unknown_error", message: "Timeout" }, 2],
])("shows the month without marks from %s", async (_, failure, asked) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockImplementation((request) =>
    request.type === "route_timeline/summary"
      ? Promise.reject(Object.assign(new Error("Failed"), failure))
      : Promise.resolve(request.type === "map_tiles/access_token" ? { token: "demo" } : {}),
  );
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("route-timeline-month")).not.toBeNull();
  });
  await card.updateComplete;
  const month = picker(card);
  const [previous, next] = await open(month);
  expect(month.renderRoot.querySelectorAll(".grid button")).toHaveLength(21);
  expect(month.renderRoot.querySelectorAll(".moved")).toHaveLength(0);
  // An older backend has nothing to give, while a failed month is asked again when it shows again.
  previous.click();
  await month.updateComplete;
  next.click();
  previous.click();
  await vi.waitFor(() => {
    expect(callWS.mock.calls.filter(([{ type }]) => type === "route_timeline/summary").length).toBe(asked + 2);
  });
});

async function open(month: MonthPicker) {
  find(month.renderRoot, ".trigger").dispatchEvent(new MouseEvent("click"));
  await month.updateComplete;
  return [...month.renderRoot.querySelectorAll<HTMLButtonElement>("header button")];
}

it("names the calendar with its day and closes it when focus moves past it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({});
  const month = await vi.waitFor(() => picker(card));
  const trigger = find(month.renderRoot, ".trigger");
  expect([trigger.getAttribute("aria-label"), trigger.textContent.trim()]).toEqual([
    "Date, Wed, Mar 12, 2025",
    "Wed, Mar 12, 2025",
  ]);
  const [previous] = await open(month);
  const dialog = find(month.renderRoot, '[role="dialog"]');
  const leave = async (relatedTarget: EventTarget | null) => {
    previous.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true, relatedTarget }));
    await month.updateComplete;
    return month.renderRoot.querySelector('[role="dialog"]') !== null;
  };
  // Within the calendar, or to nowhere such as the browser's own controls, it stays open.
  expect([await leave(dialog), await leave(trigger), await leave(null)]).toEqual([true, true, true]);
  expect(await leave(find(card.renderRoot, '[aria-label="Next day"]'))).toBe(false);
});

it("leaves out short moves and loads a month again when the integration rebuilds its days", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, subscribeMessage } = setup();
  const answers = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  const marks = { "2025-02-04": { "person.example": { distance_m: 30, trips: 1, stays: 1 } } };
  let asked = 0;
  callWS.mockImplementation((request) => {
    if (request.type === "route_timeline/summary") return answers[asked++]?.promise ?? Promise.resolve(marks);
    return Promise.resolve(
      request.type === "map_tiles/access_token" ? { token: "demo" } : { "person.example": [trip] },
    );
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const month = picker(card);
  const [previous, next] = await open(month);
  const [changed] = subscribeMessage.mock.calls[0];
  // A change while the month loads asks for it again, and the overtaken answer is dropped.
  changed("2025-03-01");
  answers[0].resolve({ "2025-03-04": { "person.example": { distance_m: 9000, trips: 1, stays: 1 } } });
  await vi.waitFor(() => {
    expect(asked).toBe(2);
  });
  expect(month.renderRoot.querySelectorAll(".moved")).toHaveLength(0);
  // So is an answer for the tracker filter the card has left.
  card.renderRoot.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  await card.updateComplete;
  answers[1].resolve(marks);
  await vi.waitFor(() => {
    expect(asked).toBe(3);
  });
  previous.click();
  await vi.waitFor(() => {
    expect(asked).toBe(4);
  });
  // Thirty meters is GPS drift, not a trip.
  await month.updateComplete;
  expect(month.renderRoot.querySelectorAll(".grid button small:not(:empty)")).toHaveLength(0);
  changed("2025-04-02");
  await month.updateComplete;
  expect(asked).toBe(4);
  changed("2025-03-31");
  await vi.waitFor(() => {
    expect(asked).toBe(5);
  });
  next.click();
  await vi.waitFor(() => {
    expect(asked).toBe(6);
  });
  find(month.renderRoot, ".trigger").dispatchEvent(new MouseEvent("click"));
  changed("*");
  await month.updateComplete;
  expect(asked).toBe(6);
});

it("moves through the month grid with the keys of a date grid", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("route-timeline-month")).not.toBeNull();
  });
  await card.updateComplete;
  const month = picker(card);
  await open(month);
  await month.updateComplete;
  const focused = () => month.shadowRoot?.activeElement?.getAttribute("aria-label");
  expect(focused()).toBe("Wed, Mar 12, 2025");
  expect(month.renderRoot.querySelectorAll('.grid [tabindex="0"]')).toHaveLength(1);
  const press = async (key: string, shiftKey = false) => {
    find(month.renderRoot, ".grid").dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
    await month.updateComplete;
    await month.updateComplete;
    return focused();
  };
  expect(await press("ArrowLeft")).toBe("Tue, Mar 11, 2025");
  expect(await press("ArrowUp")).toBe("Tue, Mar 4, 2025");
  expect(await press("ArrowRight")).toBe("Wed, Mar 5, 2025");
  expect(await press("ArrowDown")).toBe("Wed, Mar 12, 2025");
  expect(await press("ArrowDown")).toBe("Wed, Mar 12, 2025");
  expect(await press("PageUp")).toBe("Wed, Feb 12, 2025");
  expect(await press("PageUp", true)).toBe("Mon, Feb 12, 2024");
  expect(await press("PageDown")).toBe("Tue, Mar 12, 2024");
  expect(await press("Home")).toBe("Tue, Mar 12, 2024");
  document.documentElement.dir = "rtl";
  expect(await press("ArrowRight")).toBe("Mon, Mar 11, 2024");
  document.documentElement.dir = "";
  expect(month.renderRoot.querySelector("header span")?.textContent).toBe("March 2024");
  find(month.renderRoot, ".grid").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
  );
  choose(card, "0002-01-01");
  await card.updateComplete;
  const [previous] = await open(month);
  expect(previous.disabled).toBe(true);
  expect(await press("PageUp")).toBe("Tue, Jan 1, 2");
  expect(await press("PageDown", true)).toBe("Wed, Jan 1, 3");
});

it.each([
  ["the language's week", { language: "de" }, "Montag"],
  ["Home Assistant's setting", { locale: { time_format: "24", first_weekday: "saturday" } }, "Saturday"],
  ["the language's week when set so", { locale: { time_format: "24", first_weekday: "language" } }, "Sunday"],
] as const)("starts the week on %s", async (_, settings, first) => {
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, ...settings };
  callWS.mockResolvedValue({});
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("route-timeline-month")).not.toBeNull();
  });
  await card.updateComplete;
  await open(picker(card));
  expect(picker(card).renderRoot.querySelector("abbr")?.getAttribute("title")).toBe(first);
});

it.each([
  ["an older week property", { getWeekInfo: undefined }, "Sunday"],
  ["no week data", { getWeekInfo: undefined, weekInfo: undefined }, "Monday"],
])("starts the week from %s in browsers without getWeekInfo", async (_, missing, first) => {
  const saved = Object.getOwnPropertyDescriptors(Intl.Locale.prototype);
  for (const name of Object.keys(missing))
    Object.defineProperty(Intl.Locale.prototype, name, { value: undefined, configurable: true });
  try {
    const { card, callWS } = setup();
    callWS.mockResolvedValue({});
    card.setConfig({});
    await vi.waitFor(() => {
      expect(card.renderRoot.querySelector("route-timeline-month")).not.toBeNull();
    });
    await card.updateComplete;
    await open(picker(card));
    expect(picker(card).renderRoot.querySelector("abbr")?.getAttribute("title")).toBe(first);
  } finally {
    Object.defineProperties(Intl.Locale.prototype, saved);
  }
});

it.each([
  ["7", "2025-03-12", 7],
  ["30", "2025-03-12", 30],
  ["custom", "2025-03-10", 2],
])("jumps to the %s preset", async (value, end, count) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("route-timeline-month")).not.toBeNull();
  });
  choose(card, "2025-03-10");
  await card.updateComplete;
  await preset(card, value);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("section > details")).toHaveLength(count);
  });
  const month = picker(card);
  if (!month.renderRoot.querySelector("[role=dialog]"))
    find(month.renderRoot, ".trigger").dispatchEvent(new MouseEvent("click"));
  await month.updateComplete;
  expect([
    month.value,
    find(month.renderRoot, ".presets [aria-pressed=true]").getAttribute("value"),
    find(month.renderRoot, ".trigger").textContent.trim(),
  ]).toEqual([
    end,
    value,
    new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).formatRange(
      new Date(month.start),
      new Date(end),
    ),
  ]);
});

it("names a range a preset only while it ends today, and keeps its length as a custom one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({ days: 7 });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("section > details")).toHaveLength(7);
  });
  const month = picker(card);
  const trigger = find(month.renderRoot, ".trigger");
  // The pressed presets, how many fields show and how many days the grid marks, then the calendar closes again.
  const state = async (custom = false) => {
    trigger.dispatchEvent(new MouseEvent("click"));
    await month.updateComplete;
    if (custom) {
      (find(month.renderRoot, '.presets [value="custom"]') as HTMLButtonElement).click();
      await month.updateComplete;
    }
    const found = [
      [...month.renderRoot.querySelectorAll(".presets [aria-pressed=true]")].map((button) =>
        button.getAttribute("value"),
      ),
      month.renderRoot.querySelectorAll(".fields input").length,
      month.renderRoot.querySelectorAll('.grid [aria-pressed="true"]').length,
    ];
    trigger.dispatchEvent(new MouseEvent("click"));
    await month.updateComplete;
    return found;
  };
  expect(await state()).toEqual([["7"], 0, 7]);
  // Custom on a preset shows its fields only until the calendar closes.
  expect(await state(true)).toEqual([["custom"], 2, 7]);
  expect(await state()).toEqual([["7"], 0, 7]);
  card.renderRoot.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.click();
  await card.updateComplete;
  expect(await state()).toEqual([["custom"], 2, 7]);
  const [start, end] = await fields(card);
  expect([start.value, end.value]).toEqual(["2025-02-27", "2025-03-05"]);
});

it("takes a typed date only when the field is left or on Enter", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({ days: 7 });
  await vi.waitFor(() => {
    expect(picker(card).start).toBe("2025-03-06");
  });
  const [start] = await fields(card);
  const read = () => callWS.mock.calls.length;
  const before = read();
  // A browser fires change for each typed part, which would read a range per keystroke.
  start.value = "2025-03-02";
  start.dispatchEvent(new Event("change"));
  start.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  await card.updateComplete;
  expect([picker(card).start, read()]).toEqual(["2025-03-06", before]);
  start.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.waitFor(() => {
    expect(picker(card).start).toBe("2025-03-02");
  });
  // Leaving a field that holds the shown date reads nothing again.
  const after = read();
  const [again] = await fields(card);
  again.dispatchEvent(new Event("blur"));
  await card.updateComplete;
  expect(read()).toBe(after);
});

it.each([
  [
    "grows forward on the first day of history",
    "2025-03-05",
    ["2025-03-05", "2025-03-06"],
    ["2025-03-06", "2025-03-12"],
  ],
  // History that begins today has no other day, so the start field has nothing to offer.
  [
    "stays on today when history begins today",
    "2025-03-12",
    ["2025-03-12", "2025-03-12"],
    ["2025-03-12", "2025-03-12"],
  ],
])("%s with Custom", async (_, earliest, span, [low, high]) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, bounds } = setup();
  bounds.mockResolvedValue({ earliest });
  callWS.mockResolvedValue({});
  card.setConfig({});
  await vi.waitFor(() => {
    expect(picker(card).min).toBe(earliest);
  });
  choose(card, earliest);
  await card.updateComplete;
  await preset(card, "custom");
  await vi.waitFor(() => {
    expect([picker(card).start, picker(card).value]).toEqual(span);
  });
  const [start, end] = await fields(card);
  expect([start.disabled, end.min, end.max]).toEqual([span[0] === span[1], low, high]);
});

it("pages a range by its length without passing the start of history or today", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, bounds } = setup();
  bounds.mockResolvedValue({ earliest: "2025-03-01" });
  callWS.mockResolvedValue({});
  card.setConfig({ days: 7 });
  const arrow = (label: string) => find(card.renderRoot, `[aria-label="${label}"]`) as HTMLButtonElement;
  const shown = () => [picker(card).start, picker(card).value];
  await vi.waitFor(() => {
    expect(shown()).toEqual(["2025-03-06", "2025-03-12"]);
  });
  await vi.waitFor(() => {
    expect(bounds).toHaveBeenCalled();
  });
  arrow("Previous day").click();
  await card.updateComplete;
  expect([shown(), arrow("Previous day").disabled]).toEqual([["2025-03-01", "2025-03-07"], true]);
  arrow("Next day").click();
  await card.updateComplete;
  expect(shown()).toEqual(["2025-03-06", "2025-03-12"]);
});

it("moves a day with a sideways swipe on a single day only", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("section")).not.toBeNull();
  });
  const swipe = (dx: number, dy: number, { from = 200, fingers = 1, end = "touchend" } = {}) => {
    const touches = Array.from({ length: fingers }, () => ({ clientX: from, clientY: 100 }));
    const section = find(card.renderRoot, "section");
    section.dispatchEvent(Object.assign(new Event("touchstart"), { touches }));
    section.dispatchEvent(
      Object.assign(new Event(end), { changedTouches: [{ clientX: from + dx, clientY: 100 + dy }] }),
    );
  };
  const shown = () => picker(card).value;
  find(card.renderRoot, "section").dispatchEvent(
    Object.assign(new Event("touchend"), { changedTouches: [{ clientX: 0, clientY: 0 }] }),
  );
  swipe(-80, 0);
  await card.updateComplete;
  expect(shown()).toBe("2025-03-12");
  swipe(80, 0);
  await vi.waitFor(() => {
    expect(shown()).toBe("2025-03-11");
  });
  swipe(80, 50);
  swipe(30, 0);
  swipe(80, 0, { from: 10 });
  swipe(80, 0, { from: window.innerWidth - 10 });
  swipe(80, 0, { fingers: 2 });
  swipe(80, 0, { end: "touchcancel" });
  await card.updateComplete;
  expect(shown()).toBe("2025-03-11");
  swipe(-80, 10);
  await card.updateComplete;
  expect(shown()).toBe("2025-03-12");
  document.documentElement.dir = "rtl";
  swipe(-80, 0);
  await card.updateComplete;
  expect(shown()).toBe("2025-03-11");
  choose(card, "0002-01-01");
  await card.updateComplete;
  swipe(-80, 0);
  await card.updateComplete;
  expect(shown()).toBe("0002-01-01");
  await preset(card, "7");
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("section > details")).toHaveLength(7);
  });
  // Still right to left, so this swipe would step back into the past.
  swipe(-80, 0);
  await card.updateComplete;
  expect([picker(card).start < picker(card).value, picker(card).value]).toEqual([true, "2025-03-12"]);
});

it("counts miles in the month picker and lets an unexpected failure through", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS } = setup();
  callWS.mockImplementation((request) =>
    Promise.resolve(
      request.type === "route_timeline/summary"
        ? { "2025-03-03": { "person.example": { distance_m: 16093.44, trips: 1, stays: 1 } } }
        : request.type === "map_tiles/access_token"
          ? { token: "demo" }
          : { "person.example": [trip] },
    ),
  );
  card.setConfig({ distance_unit: "imperial" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const month = picker(card);
  await open(month);
  await vi.waitFor(() => {
    expect(month.renderRoot.querySelector(".moved small")?.textContent).toBe("10");
  });
  const load = (month as unknown as { distances: Distances }).distances;
  callWS.mockRejectedValueOnce(new TypeError("Broken"));
  await expect(load("2025-01-01", "2025-01-02")).rejects.toThrow("Broken");
});

it.each([
  ["at the start of history", { earliest: "2025-01-15" }, ["2025-01"]],
  ["from today without any history", { earliest: null }, ["2025-03"]],
])("stops the calendar and offers older history %s", async (_, answer, linked) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, bounds } = setup();
  bounds.mockResolvedValue(answer);
  callWS.mockResolvedValue({});
  card.setConfig({});
  const month = await vi.waitFor(() => picker(card));
  await vi.waitFor(() => {
    expect(month.min).toBe(answer.earliest ?? "2025-03-12");
  });
  const shown = [];
  const [previous] = await open(month);
  for (let step = 0; step < 3; step++) {
    await month.updateComplete;
    if (month.renderRoot.querySelector(".import"))
      shown.push(month.renderRoot.querySelector("header span")?.textContent);
    if (previous.disabled) break;
    previous.focus();
    previous.click();
  }
  await month.updateComplete;
  expect(month.shadowRoot?.activeElement?.closest(".grid")).not.toBeNull();
  expect(shown).toEqual(
    linked.map((key) =>
      new Date(key + "-01").toLocaleString("en", { month: "long", year: "numeric", timeZone: "UTC" }),
    ),
  );
  expect(month.renderRoot.querySelector(".import")?.getAttribute("href")).toBe(
    "/config/integrations/integration/route_timeline",
  );
  expect(card.renderRoot.querySelector<HTMLButtonElement>('[aria-label="Previous day"]')?.disabled).toBe(
    answer.earliest === null,
  );
});

it("keeps the calendar open-ended and quiet when the integration has no bounds", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, hass, callWS, bounds } = setup();
  callWS.mockResolvedValue({});
  card.setConfig({});
  const month = await vi.waitFor(() => picker(card));
  await vi.waitFor(() => {
    expect(bounds).toHaveBeenCalled();
  });
  await open(month);
  expect([month.min, month.renderRoot.querySelector(".import")]).toEqual(["0002-01-01", null]);
  bounds.mockRejectedValueOnce(new TypeError("Broken"));
  const internal = card as unknown as { bound: (hass: Hass, history: unknown) => Promise<void> };
  await expect(internal.bound(hass, undefined)).rejects.toThrow("Broken");
});

it("asks for the start of history again once the integration is back and keeps only the latest answer", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, hass, callWS, bounds } = setup();
  const late = Promise.withResolvers<unknown>();
  bounds
    .mockRejectedValueOnce({ code: "home_assistant_error", message: "Not loaded" })
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue({ earliest: "2025-02-01" });
  callWS.mockResolvedValue({});
  card.setConfig({});
  const month = await vi.waitFor(() => picker(card));
  await vi.waitFor(() => {
    expect(bounds).toHaveBeenCalledOnce();
  });
  const loading = (components: string[]) => ({ ...hass, config: { ...hass.config, components } });
  const started = loading(["route_timeline", "zone"]);
  card.hass = started;
  card.hass = { ...started, connected: false };
  card.hass = started;
  await vi.waitFor(() => {
    expect(month.min).toBe("2025-02-01");
  });
  late.resolve({ earliest: "2024-01-01" });
  await late.promise;
  await card.updateComplete;
  // Once the start is known, a further integration loading elsewhere does not ask again.
  const asked = bounds.mock.calls.length;
  card.hass = loading(["route_timeline", "sun"]);
  expect([month.min, bounds.mock.calls.length]).toEqual(["2025-02-01", asked]);
});

it.each([
  ["shrinks a range inside history", 7, "2025-03-08", ["2025-03-07", "2025-03-06", "2025-03-08"]],
  ["shrinks a range that began before history", 30, "2025-02-20", ["2025-02-12", "2025-02-11", "2025-02-20"]],
])("lets the end field %s", async (_, days, picked, [min, start, end]) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, bounds } = setup();
  bounds.mockResolvedValue({ earliest: "2025-03-05" });
  callWS.mockResolvedValue({});
  card.setConfig({ days });
  await vi.waitFor(() => {
    expect(picker(card).min).toBe("2025-03-05");
  });
  const field = (await fields(card))[1];
  expect(field.min).toBe(min);
  field.value = picked;
  field.dispatchEvent(new Event("blur"));
  await card.updateComplete;
  expect([picker(card).start, picker(card).value]).toEqual([start, end]);
});

it("moves the start of history after an import and opens the integration in place", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
  const { card, callWS, bounds, subscribeMessage } = setup();
  const late = Promise.withResolvers<unknown>();
  bounds.mockReturnValueOnce(late.promise).mockResolvedValue({ earliest: "2025-03-01" });
  callWS.mockResolvedValue({});
  card.setConfig({});
  const month = await vi.waitFor(() => picker(card));
  // An answer for a card that has restarted since is dropped.
  card.setConfig({});
  await vi.waitFor(() => {
    expect(picker(card).min).toBe("2025-03-01");
  });
  late.resolve({ earliest: "2024-01-01" });
  await late.promise;
  await card.updateComplete;
  expect(picker(card).min).toBe("2025-03-01");
  bounds.mockResolvedValue({ earliest: "2025-02-01" });
  await vi.waitFor(() => {
    expect(subscribeMessage.mock.calls.length).toBeGreaterThan(1);
  });
  subscribeMessage.mock.calls.at(-1)?.[0]("*");
  await vi.waitFor(() => {
    expect(picker(card).min).toBe("2025-02-01");
  });
  const navigated = vi.fn();
  window.addEventListener("location-changed", navigated);
  const push = vi.spyOn(window.history, "pushState").mockImplementation(() => undefined);
  onTestFinished(() => {
    window.removeEventListener("location-changed", navigated);
    push.mockRestore();
  });
  await open(month);
  find(month.renderRoot, "header button").dispatchEvent(new MouseEvent("click"));
  await month.updateComplete;
  const link = find(month.renderRoot, ".import");
  // The link sits above the range presets, which close the calendar.
  expect(link.compareDocumentPosition(find(month.renderRoot, ".presets"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  const modified = new MouseEvent("click", { ctrlKey: true, cancelable: true });
  link.dispatchEvent(modified);
  expect([modified.defaultPrevented, navigated.mock.calls.length]).toEqual([false, 0]);
  link.dispatchEvent(new MouseEvent("click", { cancelable: true }));
  await month.updateComplete;
  expect([push.mock.calls, navigated.mock.calls.length]).toEqual([
    [[null, "", "/config/integrations/integration/route_timeline"]],
    1,
  ]);
  expect(month.renderRoot.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  ["an administrator a link to the settings", { is_admin: true }, 1, "a", { summary: "hidden" as const }],
  ["a user a plain note", { is_admin: false }, 1, "span", {}],
  ["each archived day of a range its own note", undefined, 2, "span", {}],
])(
  "notes once that an archived day was computed with older settings, giving %s",
  async (_, user, days, tag, config) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2025-03-12T12:00:00Z"));
    const { card, hass, callWS } = setup();
    card.hass = { ...hass, user };
    callWS.mockImplementation(({ date }) =>
      Promise.resolve({ "person.example": [{ ...trip, archived: date === "2025-03-11" ? undefined : "stale" }, stop] }),
    );
    card.setConfig({ days, ...config });
    await vi.waitFor(() => {
      expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2 * days);
    });
    const notes = [...card.renderRoot.querySelectorAll(".stale")];
    expect(
      notes.map((note) => [
        note.closest("summary, .figures")?.localName,
        note.closest("details") ? "day" : "summary row",
        note.querySelector("a") ? "a" : "span",
        note.textContent.trim(),
      ]),
    ).toEqual([["p", days > 1 ? "day" : "summary row", tag, "Computed with older settings"]]);
    // An archived row also says so once selected; a current one does not.
    const said = async (row: number) => {
      card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[row].click();
      await card.updateComplete;
      return card.renderRoot.querySelector(".details")?.textContent.includes("Computed with older settings");
    };
    if (days === 1) expect([await said(0), await said(1)]).toEqual([true, false]);
    // A day of a range counts its stops, not its trips.
    expect([...card.renderRoot.querySelectorAll("summary .count")].map((count) => count.textContent.trim())).toEqual(
      days > 1 ? ["Stops 1", "Stops 1"] : [],
    );
    // Only one day carries its distances in the summary.
    expect(card.renderRoot.querySelector(".summary")?.textContent).toEqual(
      days === 1 ? expect.stringContaining("km") : expect.not.stringContaining("km"),
    );
    const push = vi.spyOn(window.history, "pushState").mockImplementation(() => undefined);
    onTestFinished(() => {
      push.mockRestore();
    });
    card.renderRoot.querySelector(".stale a")?.dispatchEvent(new MouseEvent("click", { cancelable: true }));
    expect(push.mock.calls.map(([, , url]) => url)).toEqual(
      tag === "a" ? ["/config/integrations/integration/route_timeline"] : [],
    );
  },
);

it("saves a stop as a zone at its nearest frequent place", async () => {
  const { card, hass, callWS } = setup();
  card.hass = { ...hass, states: { ...hass.states, "zone.home": { attributes: { friendly_name: "Home" } } } };
  const edge = meters([40, 40.001], [40, 40]);
  const create = vi.fn<(request: Record<string, unknown>) => Promise<unknown>>();
  create
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce({ code: "invalid_format", message: "Name taken" })
    .mockRejectedValueOnce({})
    .mockResolvedValueOnce({});
  callWS.mockImplementation(async (request) => {
    if (request.type === "route_timeline/places")
      return {
        complete: true,
        places: [
          { center: [1, 2.0012], radius: 500, name: "Plaza", visits: 12, trackers: ["person.example"] },
          { center: [1, 2.0005], radius: 1800.4, name: "Pressman Gym", visits: 9, trackers: ["person.example"] },
          { center: [5, 5.0002], radius: 50, name: null, visits: 3, trackers: ["person.example"] },
          { center: [9, 9.0001], radius: 60.4, name: "Bench", visits: 2, trackers: ["person.example"] },
          { center: [40, 40.001], radius: edge, name: "Edge", visits: 2, trackers: ["person.example"] },
        ],
      };
    if (request.type === "zone/create") return create(request);
    if (request.type === "route_timeline/day")
      return {
        "person.example": [
          { ...stop, place: "Gym" },
          { ...stop, start: 400, end: 500, center: [5, 5], place: "Cafe" },
          { ...stop, start: 600, end: 700, zone: "Home" },
          { ...stop, start: 800, end: 900, center: [9, 9] },
          { ...stop, start: 1000, end: 1100, center: [30, 30] },
          { ...stop, start: 1200, end: 1300, center: [40, 40] },
        ],
      };
    return { token: "demo" };
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(6);
  });
  const rows = () => card.renderRoot.querySelectorAll<HTMLButtonElement>(".row");
  const save = () => card.renderRoot.querySelector("route-timeline-save-zone");
  const field = () => save()?.querySelector("input");
  const type = (value: string) => {
    const input = field();
    if (input) {
      input.value = value;
      input.dispatchEvent(new Event("input"));
    }
  };
  const open = async (row: number, name: string) => {
    rows()[row].click();
    await card.updateComplete;
    save()?.querySelector("button")?.click();
    await vi.waitFor(() => {
      expect([field()?.value, (card.renderRoot as ShadowRoot).activeElement === field()]).toEqual([name, true]);
    });
  };
  const submit = async (expected: string) => {
    save()?.querySelector("form")?.requestSubmit();
    await vi.waitFor(() => {
      expect(save()?.querySelector("[role=status], [role=alert]")?.textContent).toBe(expected);
    });
  };
  rows()[2].click();
  await card.updateComplete;
  expect(save()).toBeNull();

  await open(0, "Gym");
  await submit("Saved as a zone");
  expect(create).toHaveBeenLastCalledWith({
    type: "zone/create",
    name: "Gym",
    latitude: 2.0005,
    longitude: 1,
    radius: 1000,
    icon: "mdi:map-marker",
  });

  await open(1, "Cafe");
  expect([
    field()?.closest("label")?.querySelector("small")?.textContent,
    save()?.querySelector(".area")?.textContent.trim(),
  ]).toEqual(["Zone name", "50 m around this stop"]);
  type(" ");
  await save()?.updateComplete;
  expect(save()?.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(true);
  type("sam");
  await save()?.updateComplete;
  expect(save()?.querySelector(".note")).toBeNull();
  type(" home ");
  await save()?.updateComplete;
  expect(save()?.querySelector(".note")?.textContent).toBe("A zone with this name already exists");
  type(" Corner Cafe ");
  await save()?.updateComplete;
  expect(save()?.querySelector(".note")).toBeNull();
  await submit("Couldn't save the zone: Name taken");
  expect(create).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "Corner Cafe", latitude: 5.0002, radius: 50 }),
  );
  await submit("Couldn't save the zone");
  field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await save()?.updateComplete;
  expect(save()?.querySelector("form")).not.toBeNull();
  field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await vi.waitFor(() => {
    expect([save()?.querySelector("form"), (card.renderRoot as ShadowRoot).activeElement]).toEqual([
      null,
      save()?.querySelector("button"),
    ]);
  });
  save()?.querySelector("button")?.click();
  await vi.waitFor(() => {
    expect(field()?.value).toBe("Cafe");
  });
  expect(save()?.querySelector("[role=alert]")).toBeNull();

  await open(3, "Bench");
  await submit("Saved as a zone");
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Bench", latitude: 9.0001, radius: 60 }));

  await open(4, "");
  type("Lookout");
  await submit("Saved as a zone");
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ latitude: 30, radius: 100 }));

  await open(5, "Edge");
  save()?.querySelector<HTMLButtonElement>("button[type=button]")?.click();
  await save()?.updateComplete;
  expect(save()?.querySelector("form")).toBeNull();
  expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/places")).toHaveLength(1);
});

it.each([
  ["a failed", () => Promise.reject(new Error("not_loaded"))],
  ["an incomplete", () => Promise.resolve({ complete: false, places: [] })],
])("asks for frequent places again after %s answer or a change", async (_, first) => {
  const { card, callWS, subscribeMessage } = setup();
  const places = vi.fn<() => Promise<unknown>>();
  const gym = { center: [1, 2.0005], radius: 80, name: "Gym", visits: 2, trackers: ["person.example"] };
  places.mockImplementationOnce(first).mockResolvedValue({ complete: true, places: [gym] });
  callWS.mockImplementation((request) => {
    if (request.type === "route_timeline/places") return places();
    if (request.type === "route_timeline/day") return Promise.resolve({ "person.example": [stop] });
    return Promise.resolve({ token: "demo" });
  });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  card.renderRoot.querySelector<HTMLButtonElement>(".row")?.click();
  await card.updateComplete;
  const save = () => card.renderRoot.querySelector("route-timeline-save-zone");
  const names = [];
  for (const changed of [undefined, undefined, undefined, "2025-01-01"]) {
    if (changed) subscribeMessage.mock.calls[0][0](changed);
    save()?.querySelector("button")?.click();
    await vi.waitFor(() => {
      expect(save()?.querySelector("input")).not.toBeNull();
    });
    names.push(save()?.querySelector("input")?.value);
    save()?.querySelector<HTMLButtonElement>("button[type=button]")?.click();
    await save()?.updateComplete;
  }
  expect([names, places.mock.calls.length]).toEqual([["", "Gym", "Gym", "Gym"], 3]);
});

const settingsKey = 'route-timeline-settings:["",null]';

async function settings(card: ReturnType<typeof setup>["card"]) {
  if (!card.renderRoot.querySelector("#options")) {
    card.renderRoot.querySelector<HTMLButtonElement>(".options button")?.click();
    await card.updateComplete;
  }
  const open = [...card.renderRoot.querySelectorAll<HTMLButtonElement>("#options button")].at(-1);
  open?.dispatchEvent(new MouseEvent("click"));
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("dialog")?.open).toBe(true);
  });
  return find(card.renderRoot, "dialog") as HTMLDialogElement;
}

// The parts of the card come first, in their groups, and the trackers last.
function boxes(dialog: HTMLDialogElement, index: 0 | 1) {
  const sets = [...dialog.querySelectorAll("fieldset")];
  return (index ? sets.slice(-1) : sets.slice(0, -1))
    .flatMap((set) => [...set.querySelectorAll("label")])
    .map((label) => {
      const input = find(label, "input") as HTMLInputElement;
      return { label: label.textContent.trim(), input };
    });
}

async function flip(card: ReturnType<typeof setup>["card"], dialog: HTMLDialogElement, set: 0 | 1, label: string) {
  const box = boxes(dialog, set).find((item) => item.label === label);
  if (!box) throw new Error("Missing " + label);
  box.input.click();
  await card.updateComplete;
}

it("lets a viewer switch features off from the menu, over what the dashboard set", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ heatmap: true, points: true }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({ show_export: false });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  expect(map.layout).toHaveBeenLastCalledWith("fixes", "visibility", "visible");
  const dialog = await settings(card);
  expect(dialog.getAttribute("aria-labelledby")).toBe(find(dialog, "h3").id);
  // Grouped by where each part shows; Export stands alone, so it needs no heading of its own.
  expect(
    [...dialog.querySelectorAll("fieldset")].map((set) => [
      set.querySelector("legend")?.textContent ?? null,
      [...set.querySelectorAll("label")].map((label) => label.textContent.trim()),
    ]),
  ).toEqual([
    ["List", ["Summary", "Visit info", "Car and riders", "Energy and battery", "Save as zone"]],
    ["Map", ["Zones", "Current location", "Heatmap", "GPS points"]],
    [null, ["Export"]],
    ["Trackers", ["Sam"]],
  ]);
  // Immich is not loaded, so its photos are not on offer; the dashboard turned export off and left zones opt-in.
  expect(boxes(dialog, 0).map(({ label, input }) => [label, input.checked])).toEqual([
    ["Summary", true],
    ["Visit info", true],
    ["Car and riders", true],
    ["Energy and battery", true],
    ["Save as zone", true],
    ["Zones", false],
    ["Current location", true],
    ["Heatmap", true],
    ["GPS points", true],
    ["Export", false],
  ]);
  await flip(card, dialog, 0, "Heatmap");
  await flip(card, dialog, 0, "Export");
  expect(map.layout).toHaveBeenCalledWith("heat", "visibility", "none");
  expect(JSON.parse(localStorage.getItem(settingsKey) ?? "")).toEqual({
    features: { show_heatmap: false, show_export: true },
    hidden: [],
  });
  // Going back to what the dashboard says leaves the choice to the dashboard again.
  await flip(card, dialog, 0, "Export");
  expect(JSON.parse(localStorage.getItem(settingsKey) ?? "")).toEqual({
    features: { show_heatmap: false },
    hidden: [],
  });
  await flip(card, dialog, 0, "Export");
  // The menu offers only what is on, and a layer kept on in the menu stays off while its feature is off.
  find(dialog, "footer button:last-child").dispatchEvent(new MouseEvent("click"));
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("dialog")).toBeNull();
  });
  expect(card.shadowRoot?.activeElement).toBe(card.renderRoot.querySelectorAll(".options > button")[0]);
  const items = await menu(card);
  expect(items.map((item) => item.textContent.trim())).toEqual(["Map layers", "GPS points"]);
  expect(card.renderRoot.querySelector("#export")?.textContent).toBe("Export day");
  expect(JSON.parse(localStorage.getItem(layersKey) ?? "")).toEqual({ heatmap: true, points: true });
  // Another visit on this device starts from the same choices.
  const again = setup();
  again.callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  again.card.setConfig({ show_export: false });
  await vi.waitFor(() => {
    expect(again.card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  expect((await menu(again.card)).map((item) => item.textContent.trim())).toEqual(["Map layers", "GPS points"]);
});

it("drops the layers group when no layer is on offer and puts the dashboard back on reset", async () => {
  localStorage.setItem(layersKey, JSON.stringify({ points: true }));
  localStorage.setItem(
    settingsKey,
    JSON.stringify({ features: { show_heatmap: false, show_points: false, show_export: false } }),
  );
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  expect([await menu(card), card.renderRoot.querySelector("#export")]).toEqual([[], null]);
  expect(map.layout).not.toHaveBeenCalledWith("fixes", "visibility", "visible");
  const dialog = await settings(card);
  find(dialog, "footer button").dispatchEvent(new MouseEvent("click"));
  await card.updateComplete;
  expect(localStorage.getItem(settingsKey)).toBeNull();
  expect(boxes(dialog, 0).find(({ label }) => label === "Heatmap")?.input.checked).toBe(true);
  dialog.close();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("dialog")).toBeNull();
  });
  expect((await menu(card)).map((item) => item.textContent.trim())).toEqual(["Map layers", "Heatmap", "GPS points"]);
});

it("switches the summary, current location, zones and photos for one viewer", async () => {
  const { card, hass, callWS } = setup();
  card.hass = {
    ...immich(hass),
    states: { ...hass.states, "person.example": { attributes: { longitude: 2, latitude: 3, friendly_name: "Sam" } } },
  };
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(type === "route_timeline/photos" ? { photos: [] } : { "person.example": [trip, stop] }),
  );
  card.setConfig({ summary: "hidden", hide_current_location: true });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  expect([card.renderRoot.querySelector(".summary > button"), map.marker.mock.calls.length]).toEqual([null, 0]);
  const dialog = await settings(card);
  expect(boxes(dialog, 0)[4].label).toBe("Immich photos");
  await flip(card, dialog, 0, "Summary");
  await flip(card, dialog, 0, "Current location");
  expect(card.renderRoot.querySelector(".summary > button")?.getAttribute("aria-expanded")).toBe("false");
  expect(map.marker).toHaveBeenCalled();
  const sources = map.source.mock.calls.length;
  const started = map.options.mock.calls.length;
  await flip(card, dialog, 0, "Zones");
  // Zones are drawn when the map starts, so switching them starts it again.
  await vi.waitFor(() => {
    expect(map.options.mock.calls.length).toBe(started + 1);
  });
  map.load();
  expect(map.source.mock.calls.slice(sources).map(([id]: unknown[]) => id)).toContain("zones");
  await flip(card, dialog, 0, "Immich photos");
  callWS.mockClear();
  card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")[1].click();
  await card.updateComplete;
  expect(callWS.mock.calls.filter(([{ type }]) => type === "route_timeline/photos")).toEqual([]);
  expect((JSON.parse(localStorage.getItem(settingsKey) ?? "") as { features: unknown }).features).toEqual({
    summary: true,
    location: true,
    show_zones: true,
    immich: false,
  });
});

it("keeps an expanded summary expanded when a viewer has nothing to change", async () => {
  localStorage.setItem(settingsKey, JSON.stringify({ features: { summary: true } }));
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({ summary: "expanded" });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".summary > button")?.getAttribute("aria-expanded")).toBe("true");
  });
});

it.each([
  ["broken JSON", "{broken"],
  ["a bare value", "3"],
  ["null", "null"],
  [
    "unknown and mistyped entries",
    JSON.stringify({ features: { gone: false, summary: "no", show_export: false }, hidden: "x" }),
  ],
  ["a list of features", JSON.stringify({ features: null, hidden: [3, "person.example"] })],
])("ignores %s among a viewer's stored settings", async (_name, stored) => {
  localStorage.setItem(settingsKey, stored);
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip, stop] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("section")).not.toBeNull();
  });
  await card.updateComplete;
  const dialog = await settings(card);
  const shown = (label: string) => boxes(dialog, 0).find((item) => item.label === label)?.input.checked;
  const hidden = stored.includes('"person.example"]');
  expect([shown("Summary"), shown("Export"), boxes(dialog, 1)[0].input.checked]).toEqual([
    true,
    !stored.includes('"show_export":false'),
    !hidden,
  ]);
  // The next change saves only what the card still knows.
  await flip(card, dialog, 0, "Heatmap");
  expect(JSON.parse(localStorage.getItem(settingsKey) ?? "")).toEqual({
    features: { ...(stored.includes('"show_export":false') ? { show_export: false } : {}), show_heatmap: false },
    hidden: hidden ? ["person.example"] : [],
  });
});

it("hides a tracker the viewer switched off everywhere, and points to the settings when none is left", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2025-04-20T12:00:00Z"));
  const { card, hass, callWS } = setup();
  card.hass = {
    ...hass,
    states: {
      ...hass.states,
      "person.example": { attributes: { longitude: 2, latitude: 3, friendly_name: "Sam" } },
      "device_tracker.car": { attributes: { longitude: 4, latitude: 5, friendly_name: "Car" } },
    },
  };
  const drive = { ...trip, riders: ["person.example"], energy_kwh: 1.5 };
  callWS.mockImplementation((request) => {
    if (request.type === "map_tiles/access_token") return Promise.resolve({ token: "demo" });
    if (request.type === "route_timeline/summary")
      return Promise.resolve({
        [String(request.start) < "2025-03-04" ? "2025-03-04" : "2025-04-01"]: {
          "person.example": { distance_m: 12400, trips: 2, stays: 3 },
          "device_tracker.car": { distance_m: 15000, trips: 2, stays: 2 },
        },
      });
    return Promise.resolve({
      "device_tracker.car": [drive, { ...stop, center: [3, 3] }],
      "person.example": [{ ...trip, vehicle: "device_tracker.car" }, stop],
    });
  });
  card.setConfig({
    entities: [{ entity: "person.example" }, { entity: "device_tracker.car" }, { entity: "person.away" }],
  });
  const key = 'route-timeline-settings:["",["person.example","device_tracker.car","person.away"]]';
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(2);
  });
  map.load();
  const [[marker]] = map.marker.mock.calls;
  const chips = () =>
    [...card.renderRoot.querySelectorAll("nav button")].map((chip) => chip.getAttribute("aria-label"));
  expect(chips()).toEqual(["All", "Sam", "Car"]);
  const month = picker(card);
  const marked = async (label: string) => {
    month.renderRoot.querySelector<HTMLButtonElement>(".trigger")?.click();
    await month.updateComplete;
    // Only today's month is asked again on every opening, so an earlier one shows what was asked first.
    month.renderRoot.querySelectorAll<HTMLButtonElement>("header button")[0].click();
    await vi.waitFor(() => {
      const fourth = [...month.renderRoot.querySelectorAll(".grid button")].find((cell) =>
        cell.getAttribute("aria-label")?.startsWith("Tue, Mar 4"),
      );
      expect(fourth?.getAttribute("aria-label")).toBe("Tue, Mar 4, 2025, " + label);
    });
    month.renderRoot.querySelector<HTMLButtonElement>(".trigger")?.click();
    await month.updateComplete;
  };
  await marked("15 km");
  const dialog = await settings(card);
  // A tracker the dashboard lists stays on offer on days it has nothing to show.
  expect(boxes(dialog, 1).map(({ label, input }) => [label, input.checked])).toEqual([
    ["Sam", true],
    ["Car", true],
    ["person.away", true],
  ]);
  map.marker.mockClear();
  await flip(card, dialog, 1, "Car");
  expect(JSON.parse(localStorage.getItem(key) ?? "")).toEqual({ features: {}, hidden: ["device_tracker.car"] });
  expect(chips()).toEqual(["All", "Sam"]);
  // The map keeps its first marker for the one tracker left rather than adding the car's again.
  expect([map.marker.mock.calls.length, marker.textContent]).toEqual([0, "S"]);
  const rows = [...card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")];
  // The ride still names the car it took, while the hidden car's own drive and figures are gone.
  expect(rows.map((row) => row.querySelector("strong + small")?.textContent ?? null)).toEqual(["Car", null]);
  expect(rows[0].querySelector("strong")?.textContent).toBe("Driving");
  rows[0].click();
  await card.updateComplete;
  expect(card.renderRoot.querySelectorAll(".details .line")).toHaveLength(0);
  expect(card.renderRoot.querySelector(".details .actions")).toBeNull();
  await marked("12.4 km");
  card.renderRoot.querySelector<HTMLButtonElement>('nav [aria-label="Sam"]')?.click();
  await card.updateComplete;
  await flip(card, dialog, 1, "Sam");
  expect(card.renderRoot.querySelectorAll(".row, .summary")).toHaveLength(0);
  await flip(card, dialog, 1, "Sam");
  // A tracker picked before it was hidden comes back unpicked.
  expect([
    card.renderRoot.querySelectorAll(".row").length,
    chips(),
    card.renderRoot.querySelector('nav [aria-pressed="true"]')?.getAttribute("aria-label"),
  ]).toEqual([2, ["All", "Sam"], "All"]);
  await flip(card, dialog, 1, "Sam");
  // A tracker with nothing on these days still counts as shown, so the card is not yet empty for want of trackers.
  expect(card.renderRoot.querySelector("section .notice")).toBeNull();
  await flip(card, dialog, 1, "person.away");
  const notice = find(card.renderRoot, "section .notice");
  expect(notice.textContent).toContain("Every tracker is hidden.");
  dialog.close();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("dialog")).toBeNull();
  });
  const opener = find(notice, "button") as HTMLButtonElement;
  opener.click();
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector("dialog")?.open).toBe(true);
  });
  card.renderRoot.querySelector("dialog")?.close();
  await vi.waitFor(() => {
    expect(card.shadowRoot?.activeElement).toBe(opener);
  });
});

it("never shows a tracker the dashboard leaves out, even if a viewer stored it", async () => {
  localStorage.setItem(
    'route-timeline-settings:["",["person.example"]]',
    JSON.stringify({ features: {}, hidden: ["device_tracker.other"] }),
  );
  const { card, callWS } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValue({ "person.example": [trip], "device_tracker.other": [stop] });
  card.setConfig({ entities: [{ entity: "person.example" }] });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const dialog = await settings(card);
  expect(boxes(dialog, 1).map(({ label }) => label)).toEqual(["Sam"]);
});

it.each([
  [
    "on",
    {},
    [
      ["device_tracker.car drove 1 km", "1.5 kWh used · 1,500 Wh/km", "button"],
      ["Visit 1 of 2, 3 min on average", "route-timeline-save-zone"],
      ["Charged here", "Only visit in this period", "10 min", "route-timeline-save-zone"],
      ["Visit 2 of 2, 3 min on average · previous Jan 1, 00:00", "route-timeline-save-zone"],
    ],
  ],
  ["off", { show_energy: false, show_visits: false, show_rides: false, show_save_zone: false }, [[], [], [], []]],
] as const)("shows the details and actions of features the dashboard turned %s", async (_, config, expected) => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({
    "device_tracker.car": [
      { ...trip, riders: ["person.example"], energy_kwh: 1.5 },
      { ...stop, center: [5, 5], start: 400, end: 500, charging_s: 600 },
    ],
    "person.example": [{ ...trip, vehicle: "device_tracker.car" }, stop, { ...stop, start: 600, end: 700 }],
  });
  card.setConfig(config);
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(4);
  });
  const seen: (string | null)[][] = [];
  for (const row of card.renderRoot.querySelectorAll<HTMLButtonElement>(".row")) {
    const badges = [...row.querySelectorAll(".badge")].map((badge) => badge.getAttribute("aria-label"));
    row.click();
    await card.updateComplete;
    const details = card.renderRoot.querySelectorAll(".details .line, .details .actions > *");
    seen.push([
      ...badges,
      ...[...details].map((item) => (item.classList.contains("line") ? item.textContent.trim() : item.localName)),
    ]);
    row.click();
    await card.updateComplete;
  }
  expect(seen).toEqual(expected);
});

it("drops an open settings panel when the card leaves the page", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  const dialog = await settings(card);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  card.remove();
  // A browser closes a dialog that leaves the page.
  dialog.dispatchEvent(new Event("close"));
  document.body.append(card);
  await card.updateComplete;
  expect([card.renderRoot.querySelector("dialog"), focus.mock.calls.length]).toEqual([null, 0]);
});

it("keeps a photo with the hidden tracker it was taken beside rather than the nearest one shown", async () => {
  const { card, hass, callWS } = setup();
  card.hass = immich(hass);
  localStorage.setItem(
    'route-timeline-settings:["",["person.example","person.alex"]]',
    JSON.stringify({ features: {}, hidden: ["person.example"] }),
  );
  const day = 86400 * 200;
  const visit = { ...stop, start: day + 100, end: day + 3700 };
  callWS.mockImplementation(({ type }) =>
    Promise.resolve(
      type === "route_timeline/photos"
        ? { photos: [photo("beside-sam", day + 200, [1, 2]), photo("beside-alex", day + 300, [1, 2.005])] }
        : { "person.example": [visit], "person.alex": [{ ...visit, center: [1, 2.005] }] },
    ),
  );
  card.setConfig({ entities: [{ entity: "person.example" }, { entity: "person.alex" }] });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelector(".row .badge")?.textContent).toBe("1");
  });
  expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
});

it("lets go of a picked tracker as soon as the viewer hides it", async () => {
  const { card, callWS } = setup();
  const later = Promise.withResolvers<unknown>();
  let answered = false;
  callWS.mockImplementation(({ type }) => {
    if (type !== "route_timeline/day") return Promise.resolve({ token: "demo" });
    if (answered) return later.promise;
    answered = true;
    return Promise.resolve({ "person.example": [trip], "device_tracker.car": [{ ...stop, start: 30, end: 40 }] });
  });
  card.setConfig({ entities: [{ entity: "person.example" }, { entity: "device_tracker.car" }] });
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll("nav button")).toHaveLength(3);
  });
  card.renderRoot.querySelectorAll<HTMLButtonElement>("nav button")[2].click();
  await card.updateComplete;
  // The day before is still on its way, so the card cannot yet tell the car is gone from the whole range.
  const today = new Date().toISOString().slice(0, 10);
  picker(card).dispatchEvent(new CustomEvent("range", { detail: { end: today, count: 2 } }));
  const dialog = await settings(card);
  await flip(card, dialog, 1, "device_tracker.car");
  expect(card.renderRoot.querySelector('nav [aria-pressed="true"]')?.getAttribute("aria-label")).toBe("All");
  later.resolve({});
});
