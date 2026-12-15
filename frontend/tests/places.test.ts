import { expect, it, vi } from "vitest";

import type { Hass, Row } from "../src/history";
import { Places } from "../src/places";

it("finishes the active lookup and replaces queued stops when the date changes", async () => {
  const pending = Promise.withResolvers<{ name: string }>();
  const nearby = vi.fn<Hass["callWS"]>().mockReturnValueOnce(pending.promise).mockResolvedValue({ name: "Port" });
  const refresh = vi.fn();
  const places = new Places({ callWS: nearby as Hass["callWS"] }, refresh);
  places.show([visit(1), visit(2)]);
  places.show([visit(1), visit(3)]);
  expect(nearby).toHaveBeenCalledTimes(1);
  pending.resolve({ name: "Park" });
  await vi.waitFor(() => {
    expect(places.name([3, 3])).toBe("Port");
  });
  places.show([visit(1)]);
  expect(nearby.mock.calls.map(([request]) => request.latitude)).toEqual([1, 3]);
  expect(places.name([3, 1])).toBe("Park");
  expect(refresh).toHaveBeenCalledTimes(2);
});

const visit = (latitude: number): Row => ({
  name: "Sam",
  color: "teal",
  entity: "person.demo",
  segment: { start: 0, end: 300, center: [3, latitude], zone: null, place: null },
});

it("retries a failed lookup with backoff while looking up the next stop", async () => {
  vi.useFakeTimers();
  const nearby = vi
    .fn<Hass["callWS"]>()
    .mockRejectedValueOnce("Connection lost")
    .mockResolvedValueOnce({ name: "Pier" })
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce({ code: "lookup_failed", message: "Timeout" })
    .mockResolvedValueOnce({ name: "Harbor" });
  const refresh = vi.fn();
  const places = new Places({ callWS: nearby as Hass["callWS"] }, refresh);
  places.show([visit(1), visit(5), visit(7)]);
  await vi.advanceTimersByTimeAsync(0);
  expect([nearby.mock.calls.length, places.name([3, 5])]).toEqual([3, "Pier"]);
  await vi.advanceTimersByTimeAsync(180000);
  expect(nearby.mock.calls.map(([request]) => request.latitude)).toEqual([1, 5, 7, 1, 1]);
  expect([places.name([3, 1]), places.name([3, 5]), places.name([3, 7]), refresh.mock.calls.length]).toEqual([
    "Harbor",
    "Pier",
    null,
    2,
  ]);
  vi.useRealTimers();
});

it("stops after three failed attempts and does not ask again", async () => {
  vi.useFakeTimers();
  const nearby = vi.fn<Hass["callWS"]>().mockRejectedValue(new Error("Offline"));
  const places = new Places({ callWS: nearby as Hass["callWS"] }, vi.fn());
  places.show([visit(1)]);
  await vi.advanceTimersByTimeAsync(600000);
  places.show([visit(1)]);
  await vi.advanceTimersByTimeAsync(600000);
  expect([nearby.mock.calls.length, places.name([3, 1])]).toEqual([3, null]);
  vi.useRealTimers();
});

it.each(["not_loaded", "unknown_command", "unauthorized", "invalid_format"])(
  "does not retry a %s error",
  async (code) => {
    const nearby = vi
      .fn<Hass["callWS"]>()
      .mockRejectedValueOnce({ code, message: "Rejected" })
      .mockResolvedValue({ name: "Pier" });
    const places = new Places({ callWS: nearby as Hass["callWS"] }, vi.fn());
    places.show([visit(1), visit(5)]);
    await vi.waitFor(() => {
      expect(places.name([3, 5])).toBe("Pier");
    });
    expect([nearby.mock.calls.length, places.name([3, 1])]).toEqual([2, null]);
  },
);

it("looks a stop up again once Google Places loads", async () => {
  const nearby = vi
    .fn<Hass["callWS"]>()
    .mockRejectedValueOnce({ code: "unknown_command", message: "Unknown command." })
    .mockRejectedValueOnce({ code: "unauthorized", message: "Unauthorized" })
    .mockResolvedValue({ name: "Harbor" });
  const places = new Places({ callWS: nearby as Hass["callWS"] }, vi.fn());
  places.show([visit(1), visit(5)]);
  await vi.waitFor(() => {
    expect(nearby).toHaveBeenCalledTimes(2);
  });
  expect(places.loaded()).toBe(true);
  places.show([visit(1), visit(5)]);
  await vi.waitFor(() => {
    expect(places.name([3, 1])).toBe("Harbor");
  });
  expect([nearby.mock.calls.length, places.name([3, 5]), places.loaded()]).toEqual([3, null, false]);
});
