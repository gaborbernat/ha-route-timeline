import type { Config } from "./editor";

// Each optional part of the card, under the config key the dashboard already uses for it where there is one, grouped by
// where it shows; the panel and the card editor list them the same way.
export const groups = [
  ["list", ["summary", "show_visits", "show_rides", "show_energy", "immich", "show_save_zone"]],
  ["map", ["show_zones", "location", "show_heatmap", "show_points"]],
  ["export", ["show_export"]],
] as const;
export const features = groups.flatMap(([, members]) => members);
export type Feature = (typeof groups)[number][1][number];

// What one viewer changed on one device: features switched on or off, and trackers they chose not to see.
export interface View {
  features: Partial<Record<Feature, boolean>>;
  hidden: string[];
}

export function dashboard(config: Config, feature: Feature) {
  if (feature === "summary") return config.summary !== "hidden";
  if (feature === "location") return !config.hide_current_location;
  // Zones were opt-in before they became a feature, so only they start off.
  if (feature === "show_zones") return config.show_zones === true;
  return config[feature] !== false;
}

export function shown(config: Config, view: View, feature: Feature) {
  return view.features[feature] ?? dashboard(config, feature);
}

// The card reads its options from the config, so a viewer's choices become the config it works with.
export function applied(config: Config, view: View): Config {
  const result: Config = { ...config };
  for (const feature of features) {
    const on = shown(config, view, feature);
    if (feature === "summary")
      result.summary = on ? (config.summary === "hidden" ? "collapsed" : config.summary) : "hidden";
    else if (feature === "location") result.hide_current_location = !on;
    else result[feature] = on;
  }
  return result;
}

// Keyed like the map layers, so a dashboard that changes its title or trackers starts over with its own defaults.
function key(config: Config) {
  return (
    "route-timeline-settings:" + JSON.stringify([config.title ?? "", config.entities?.map(({ entity }) => entity)])
  );
}

// What this device saved under a key, or undefined when nothing readable is there.
export function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

// A stored choice for a feature or tracker the card no longer has is left out rather than trusted.
export function remembered(config: Config): View {
  const saved = stored(key(config));
  const { features: chosen, hidden } = (typeof saved === "object" ? saved : {}) as Partial<Record<keyof View, unknown>>;
  const known = new Set<string>(features);
  return {
    features: Object.fromEntries(
      Object.entries(typeof chosen === "object" && chosen !== null ? chosen : {}).filter(
        ([name, on]) => known.has(name) && typeof on === "boolean",
      ),
    ),
    hidden: Array.isArray(hidden) ? hidden.filter((entity): entity is string => typeof entity === "string") : [],
  };
}

export function remember(config: Config, view: View) {
  if (Object.keys(view.features).length || view.hidden.length) localStorage.setItem(key(config), JSON.stringify(view));
  else localStorage.removeItem(key(config));
}
