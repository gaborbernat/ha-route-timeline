import { expect, it } from "vitest";

import { dates } from "../src/history";

it("includes leap day across a month boundary", () => {
  expect(dates("2024-03-01", 3)).toEqual(["2024-03-01", "2024-02-29", "2024-02-28"]);
});
