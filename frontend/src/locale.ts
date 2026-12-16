import type { Config } from "./editor";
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

export function formatters({ language, config, locale }: Hass, unit?: Config["distance_unit"]) {
  const preference = locale?.time_format ?? "24";
  const hour12 = preference === "12" || preference === "24" ? preference === "12" : undefined;
  const locales = preference === "system" ? undefined : language;
  const time = { timeZone: config.time_zone, minute: "2-digit", hour12 } as const;
  // Pad hours on a 24-hour clock only, the way Home Assistant shows times: 09:05, but 9:05 AM.
  const padded = new Intl.DateTimeFormat(locales, { ...time, hour: "2-digit" });
  const hour = padded.resolvedOptions().hour12 ? "numeric" : "2-digit";
  const clock = new Intl.DateTimeFormat(locales, { ...time, hour });
  const moment = new Intl.DateTimeFormat(locales, { ...time, hour, month: "short", day: "numeric" });
  const minutes = new Intl.NumberFormat(language, { style: "unit", unit: "minute", maximumFractionDigits: 0 });
  const miles = imperial(config.unit_system.length, unit);
  const day = new Intl.DateTimeFormat(language, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const brief = new Intl.DateTimeFormat(language, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const hours = new Intl.NumberFormat(language, { style: "unit", unit: "hour" });
  const days = new Intl.NumberFormat(language, { style: "unit", unit: "day" });
  const length = new Intl.NumberFormat(language, {
    maximumFractionDigits: 2,
    style: "unit",
    unit: miles ? "mile" : "kilometer",
  });
  const fine = new Intl.NumberFormat(language, { maximumFractionDigits: 1 });
  const coarse = new Intl.NumberFormat(language, { maximumFractionDigits: 0 });
  return {
    clock,
    day,
    shortDay: new Intl.DateTimeFormat(language, { dateStyle: "short", timeZone: "UTC" }),
    period: (start: string, end: string) => brief.formatRange(new Date(start), new Date(end)),
    weekStart: firstWeekday(day.resolvedOptions().locale, locale?.first_weekday),
    duration(seconds: number) {
      const total = Math.round(seconds / 60);
      if (total < 60) return minutes.format(total);
      // Past a day the minutes no longer matter, so a long stay reads as days and hours.
      if (total >= 1440) {
        const rest = Math.floor((total % 1440) / 60);
        return days.format(Math.floor(total / 1440)) + (rest ? " " + hours.format(rest) : "");
      }
      return hours.format(Math.floor(total / 60)) + (total % 60 ? " " + minutes.format(total % 60) : "");
    },
    distance: (meters: number) => length.format(meters / (miles ? 1609.344 : 1000)),
    when: (seconds: number) => moment.format(seconds * 1000),
    // A bare number for tight spaces such as a calendar cell, in the unit distance uses.
    compact(meters: number) {
      const value = meters / (miles ? 1609.344 : 1000);
      return (value < 10 ? fine : coarse).format(value);
    },
  };
}

export function imperial(length: string, unit: Config["distance_unit"]) {
  return unit === "imperial" || (unit !== "metric" && length === "mi");
}

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// Home Assistant's first weekday setting, where "language" takes the language's week, as its own frontend does:
// browsers expose it as getWeekInfo() or, in older versions, weekInfo, and without either the week starts on Monday.
function firstWeekday(language: string, setting = "language") {
  if (weekdays.includes(setting)) return weekdays.indexOf(setting);
  const locale: Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } } =
    new Intl.Locale(language);
  return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
}
