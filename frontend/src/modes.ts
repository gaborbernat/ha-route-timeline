import type { Trip } from "./history";
import type { Messages } from "./locale";

// The integration names each mode once, whatever the phone reported. Icon maps written for the raw states still apply.
const reported: Partial<Record<string, string[]>> = {
  Driving: ["automotive", "in_vehicle"],
  Walking: ["on_foot"],
  Bike: ["cycling", "on_bicycle"],
};

export function modeName(activity: string, text: Messages) {
  const names: Partial<Record<string, string>> = {
    Driving: text.driving,
    Walking: text.walking,
    Running: text.running,
    Bike: text.bike,
  };
  return names[activity] ?? activity;
}

export function modeIcon(icons: Record<string, string> | undefined, activity: string) {
  if (!icons) return undefined;
  const lookup = new Map(Object.entries(icons).map(([state, icon]) => [state.toLowerCase(), icon]));
  return [activity, ...(reported[activity] ?? [])].map((state) => lookup.get(state.toLowerCase())).find(Boolean);
}

// A trip linked to a car, or the car's own drive with its riders or energy, was a drive whatever the phone reported.
export function mode({ activity, vehicle, riders, energy_kwh }: Trip) {
  return vehicle || riders?.length || energy_kwh !== undefined ? "Driving" : activity;
}
