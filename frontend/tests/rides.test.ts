import { expect, it } from "vitest";

import type { Row } from "../src/history";
import { carried, shared } from "../src/rides";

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
  expect([[...hidden], [...rides]]).toEqual([[drive], [[long, [drive]]]]);
});

it("keeps a car's drive that no shown rider rode along in", () => {
  const drive = row("device_tracker.car", { ...trip, start: 10, end: 20, riders: ["person.a"] });
  const before = row("person.a", { ...trip, start: 0, end: 10, vehicle: "device_tracker.car" });
  const other = row("person.a", { ...trip, start: 10, end: 20, vehicle: "device_tracker.van" });
  expect(shared([drive, before, other]).hidden.size).toBe(0);
});

it("counts the drives of one ride that the car split at a short stop as one drive", () => {
  const first = row("device_tracker.car", {
    ...trip,
    start: 10,
    end: 20,
    riders: ["person.a"],
    energy_kwh: 1,
    odometer_m: 1000,
    battery: [80, 78],
  });
  const parked = row("device_tracker.car", { start: 20, end: 25, center: [0, 0], zone: null, place: null });
  const second = row("device_tracker.car", {
    ...trip,
    start: 25,
    end: 40,
    riders: ["person.a", "person.b"],
    energy_kwh: 2,
    odometer_m: 3000,
    battery: [78, 74],
  });
  const ride = row("person.a", { ...trip, start: 8, end: 42, vehicle: "device_tracker.car" });
  const { hidden, rides } = shared([ride, first, parked, second]);
  expect([hidden.size, rides.get(ride)]).toEqual([3, [first, second]]);
  expect(carried(ride.segment, [first, second])).toMatchObject({
    start: 10,
    end: 40,
    distance_m: 200,
    energy_kwh: 3,
    odometer_m: 4000,
    battery: [80, 74],
    riders: ["person.a", "person.b"],
  });
  const unmetered = row("device_tracker.car", { ...trip, start: 50, end: 60 });
  expect(carried(ride.segment, [first, unmetered])).toMatchObject({ energy_kwh: undefined, battery: undefined });
  expect([carried(ride.segment, []), carried(ride.segment, [first])]).toEqual([ride.segment, first.segment]);
});

it("keeps the stop where the car charged after a shared drive", () => {
  const drive = row("device_tracker.car", { ...trip, start: 10, end: 20, riders: ["person.a"] });
  const ride = row("person.a", { ...trip, start: 10, end: 20, vehicle: "device_tracker.car" });
  const parked = { start: 20, end: 90, center: [0, 0] as [number, number], zone: null, place: null };
  const charged = row("device_tracker.car", { ...parked, charging_s: 60 });
  const idle = row("device_tracker.car", parked);
  expect([shared([ride, drive, charged]).hidden, shared([ride, drive, idle]).hidden]).toEqual([
    new Set([drive]),
    new Set([drive, idle]),
  ]);
});
