import { expect, it } from "vitest";

import type { Row } from "../src/history";
import { shared } from "../src/rides";

const trip = { path: [[0, 0]] as [number, number][], distance_m: 100, activity: null };

function row(entity: string, segment: Row["segment"]): Row {
  return { entity, color: "red", segment };
}

it("gives the drive to each rider's longest overlapping trip and keeps a car that parked out of view", () => {
  const drive = row("device_tracker.car", { ...trip, start: 10, end: 20, riders: ["person.a"] });
  const long = row("person.a", { ...trip, start: 8, end: 18, vehicle: "device_tracker.car" });
  const short = row("person.a", { ...trip, start: 18, end: 25, vehicle: "device_tracker.car" });
  const elsewhere = row("person.b", { ...trip, start: 10, end: 20, vehicle: "device_tracker.car" });
  const { hidden, rides } = shared([long, short, drive, elsewhere]);
  expect([[...hidden], [...rides]]).toEqual([[drive], [[long, drive]]]);
});

it("keeps a car's drive that no shown rider rode along in", () => {
  const drive = row("device_tracker.car", { ...trip, start: 10, end: 20, riders: ["person.a"] });
  const before = row("person.a", { ...trip, start: 0, end: 10, vehicle: "device_tracker.car" });
  const other = row("person.a", { ...trip, start: 10, end: 20, vehicle: "device_tracker.van" });
  expect(shared([drive, before, other]).hidden.size).toBe(0);
});
