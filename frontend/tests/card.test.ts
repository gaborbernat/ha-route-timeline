import "../src/card";

import type * as MapLibre from "maplibre-gl";
import type { MapOptions } from "maplibre-gl";
import { afterEach, expect, it, vi } from "vitest";

import type { Config } from "../src/editor";
import type { Hass } from "../src/history";

const map = vi.hoisted(() => ({
  load: vi.fn<() => void>(),
  options: vi.fn<(options: MapOptions) => void>(),
  data: vi.fn(),
  fit: vi.fn<(bounds: MapLibre.LngLatBounds) => void>(),
  source: vi.fn(),
  layout: vi.fn(),
  remove: vi.fn(),
  resize: vi.fn(),
  observe: vi.fn<(callback: ResizeObserverCallback) => void>(),
}));
vi.mock("maplibre-gl", async (original) => {
  const { LngLatBounds } = await original<typeof MapLibre>();
  return {
    LngLatBounds,
    setWorkerUrl: vi.fn(),
    NavigationControl: vi.fn(),
    Map: class {
      constructor(options: MapOptions) {
        map.options(options);
      }
      addControl = vi.fn();
      addLayer = vi.fn();
      addImage = vi.fn();
      resize = map.resize;
      addSource = map.source;
      getSource = () => ({ setData: map.data });
      fitBounds = map.fit;
      remove = map.remove;
      getLayer = () => map.source.mock.calls.some(([id]) => id === "satellite");
      setLayoutProperty = map.layout;
      on(_event: string, callback: () => void) {
        map.load.mockImplementation(callback);
      }
    },
  };
});

afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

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
  const hass: Hass = {
    connected: true,
    config: { time_zone: "UTC", unit_system: { length: "km" } },
    states: {
      "person.example": { attributes: { friendly_name: "Sam" } },
      "zone.removed": undefined,
      "zone.a": { attributes: { latitude: 1, longitude: 1, radius: 10 } },
    },
    connection: { subscribeMessage },
    callWS: callWS as Hass["callWS"],
  };
  card.hass = hass;
  document.body.append(card);
  return { card, hass, unsubscribe, subscribeMessage, callWS };
}

const trip = {
  start: 10,
  end: 20,
  path: [
    [1, 1],
    [1, 2],
  ],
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
  root.querySelectorAll<HTMLButtonElement>("header button")[2].click();
  expect(map.layout).toHaveBeenCalledWith("imagery", "visibility", "visible");
  root.querySelectorAll<HTMLButtonElement>("nav button")[1].click();
  await card.updateComplete;
  expect(root.querySelectorAll(".row")).toHaveLength(2);
  expect(root.querySelector("section")?.textContent).not.toContain("Sam");
  const before = map.fit.mock.calls.length;
  root.querySelectorAll<HTMLButtonElement>(".row")[0].click();
  expect(map.fit).toHaveBeenCalledTimes(before + 1);
  root.querySelectorAll<HTMLButtonElement>("header button")[0].click();
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(4);
  });
  root.querySelectorAll<HTMLButtonElement>("header button")[1].click();
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(5);
  });
  const change = subscribeMessage.mock.calls[0][0];
  change("1900-01-01");
  expect(callWS).toHaveBeenCalledTimes(5);
  change("*");
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(7);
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

it("shows empty dates and errors", async () => {
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "example" }).mockResolvedValueOnce({}).mockRejectedValue(new Error("Offline"));
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("No trips or stops");
  });
  map.load();
  expect(map.fit).not.toHaveBeenCalled();
  const date = card.renderRoot.querySelectorAll("input")[0];
  date.value = "";
  date.dispatchEvent(new Event("change"));
  expect(callWS).toHaveBeenCalledTimes(2);
  date.value = "2025-01-02";
  date.dispatchEvent(new Event("change"));
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Unable to load 2025-01-02");
  });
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
  const { card } = setup();
  expect(() => {
    card.setConfig({ days: 31 });
  }).toThrow("Choose 1 to 30 days");
  const editor = Card.getConfigElement();
  editor.setConfig({ days: 7 });
  document.body.append(editor);
  await editor.updateComplete;
  const change = vi.fn<(event: Event) => void>();
  editor.addEventListener("config-changed", change);
  const form = editor.renderRoot.querySelectorAll<HTMLElement & { computeLabel: (item: { label: string }) => string }>(
    "ha-form",
  )[0];
  expect(form.computeLabel({ label: "Tracks" })).toBe("Tracks");
  form.dispatchEvent(new CustomEvent("value-changed", { detail: { value: { show_zones: true } } }));
  expect(change.mock.calls[0][0]).toMatchObject({ detail: { config: { days: 7, show_zones: true } } });
});

it("drops queued days and ignores failures for a previous date", async () => {
  const { card, callWS } = setup();
  const pending = Promise.withResolvers<unknown>();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockReturnValueOnce(pending.promise).mockResolvedValue({});
  card.setConfig({ days: 2 });
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(2);
  });
  const date = card.renderRoot.querySelectorAll("input")[0];
  date.value = "2020-02-15";
  date.dispatchEvent(new Event("change"));
  pending.reject(new Error("Offline"));
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledTimes(4);
  });
  expect(callWS.mock.calls.slice(2).map(([request]) => request.date)).toEqual(["2020-02-15", "2020-02-14"]);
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
  const date = card.renderRoot.querySelectorAll("input")[0];
  date.value = "2020-02-15";
  date.dispatchEvent(new Event("change"));
  subscribing.resolve(unsubscribe);
  await vi.waitFor(() => {
    expect(callWS).toHaveBeenCalledWith({ date: "2020-02-15", type: "route_timeline/day" });
  });
  unsubscribe.mockRejectedValueOnce(new Error("Lost connection"));
  card.remove();
  map.load();
  reading.resolve({ "person.example": [trip] });
  await reading.promise;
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
  const { card, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "demo" }).mockResolvedValueOnce({}).mockRejectedValue(new Error("Offline"));
  card.setConfig({});
  await vi.advanceTimersByTimeAsync(1200000);
  const view = card.renderRoot.querySelectorAll("route-timeline-map")[0];
  await view.updateComplete;
  expect(view.renderRoot.textContent).toContain("Map unavailable");
  expect(map.resize).toHaveBeenCalledOnce();
});

it("refreshes the selected date after reconnection on the same socket", async () => {
  const { card, hass, callWS, subscribeMessage } = setup();
  callWS
    .mockResolvedValueOnce({ token: "demo" })
    .mockResolvedValueOnce({})
    .mockResolvedValue({ "person.example": [trip] });
  card.setConfig({});
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("No trips or stops");
  });
  card.hass = { ...hass, connected: false };
  card.hass = hass;
  await vi.waitFor(() => {
    expect(card.renderRoot.querySelectorAll(".row")).toHaveLength(1);
  });
  expect(subscribeMessage).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls[2]).toEqual(callWS.mock.calls[1]);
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
  const date = card.renderRoot.querySelectorAll("input")[0].value;
  card.hass = { ...hass, language: "de-AT", config: { ...hass.config, unit_system: { length: "mi" } } };
  await vi.waitFor(() => {
    expect(map.options.mock.calls.at(-1)?.[0].locale?.["NavigationControl.ZoomIn"]).toBe("Vergrößern");
  });
  expect(card.renderRoot.textContent).toContain("Routenverlauf");
  expect(card.renderRoot.textContent).toContain("0,62");
  expect(card.renderRoot.textContent).toContain("Aufenthalt");
  expect(card.renderRoot.querySelectorAll("input")[0].value).toBe(date);
  expect(subscribeMessage).toHaveBeenCalledTimes(1);
  expect(callWS.mock.calls.filter(([request]) => request.type === "route_timeline/day")).toHaveLength(1);
});

it("localizes the editor and dashboard picker", async () => {
  const { hass } = setup();
  const editor = document.createElement("route-timeline-editor");
  editor.hass = { ...hass, language: "en-GB" };
  document.body.append(editor);
  await editor.updateComplete;
  const form = editor.renderRoot.querySelectorAll<
    HTMLElement & { schema: { selector: { object: { fields: { color: { label: string } } } } }[] }
  >("ha-form")[0];
  expect(form.schema[0].selector.object.fields.color.label).toBe("Colour"); // codespell:ignore colour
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

it("uses the latest language if it changes before the first render", async () => {
  const { card, hass, callWS } = setup();
  callWS.mockResolvedValueOnce({ token: "first" }).mockResolvedValue({});
  card.setConfig({});
  card.hass = { ...hass, language: "hu" };
  await vi.waitFor(() => {
    expect(card.renderRoot.textContent).toContain("Nincsenek utak vagy megállások");
  });
  expect(map.options.mock.calls[0][0].locale?.["NavigationControl.ZoomIn"]).toBe("Nagyítás");
  expect(map.options).toHaveBeenCalledTimes(1);
});
