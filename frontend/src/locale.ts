import type { Hass } from "./history";
import english from "./translations/en.json";

export type Messages = typeof english;

const catalogs = new Map(
  Object.entries(import.meta.glob<Messages>("./translations/*.json", { eager: true, import: "default" })).map(
    ([path, messages]) => [path.slice("./translations/".length, -5).toLowerCase(), messages],
  ),
);

export function messages(language = document.documentElement.lang) {
  const tag = language.toLowerCase();
  return catalogs.get(tag) ?? catalogs.get(tag.split("-")[0]) ?? english;
}

export function formatters({ language, config }: Hass) {
  const clock = new Intl.DateTimeFormat(language, {
    timeZone: config.time_zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const minutes = new Intl.NumberFormat(language, { style: "unit", unit: "minute", maximumFractionDigits: 0 });
  const miles = config.unit_system.length === "mi";
  const length = new Intl.NumberFormat(language, {
    maximumFractionDigits: 2,
    style: "unit",
    unit: miles ? "mile" : "kilometer",
  });
  return {
    clock,
    minutes,
    distance: (meters: number) => length.format(meters / (miles ? 1609.344 : 1000)),
  };
}
