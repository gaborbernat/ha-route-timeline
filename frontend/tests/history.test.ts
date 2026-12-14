import { expect, it } from "vitest";

import { dates, distance } from "../src/history";

it("includes leap day across a month boundary", () => {
  expect(dates("2024-03-01", 3)).toEqual(["2024-03-01", "2024-02-29", "2024-02-28"]);
});
it("uses the configured length system", () => {
  expect(distance(1609.344, "mi")).toMatch(/^1\s?mi/);
  expect(distance(1000, "km")).toMatch(/^1\s?km/);
});
