import { expect, it, vi } from "vitest";

import type { Hass, Row } from "../src/history";
import { Places } from "../src/places";

it("finishes the active lookup and replaces queued stops when the date changes", async () => {
  const pending = Promise.withResolvers<{ name: string }>();
  const nearby = vi.fn<Hass["callWS"]>().mockReturnValueOnce(pending.promise).mockResolvedValue({ name: "Port" });
  const refresh = vi.fn();
  const places = new Places({ callWS: nearby as Hass["callWS"] }, refresh);
  const visit = (latitude: number): Row => ({
    name: "Sam",
    color: "teal",
    entity: "person.demo",
    segment: { start: 0, end: 300, center: [3, latitude], zone: null, place: null },
  });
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
