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
