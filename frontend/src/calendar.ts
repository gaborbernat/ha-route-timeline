import "./month";

import { mdiCalendarRange, mdiChevronLeft, mdiChevronRight } from "@mdi/js";
import { html } from "lit";

import { shift } from "./history";
import { icon } from "./icon";
import type { formatters, Messages } from "./locale";
import type { Distances } from "./month";

export const firstDay = "0002-01-01";

// The first day with history, as far as the integration knows; undefined when it cannot say.
export type Bounds = string | undefined;

export function dateControls(
  days: string[],
  today: string,
  format: ReturnType<typeof formatters>,
  text: Messages,
  navigate: (end: string, count: number) => void,
  distances: Distances,
  first: Bounds,
) {
  const lowest = first ?? firstDay;
  const end = days[0];
  const start = days[days.length - 1];
  const range = days.length > 1;
  const earliest = shift(end, -29);
  const presets: Record<string, string> = { "1": text.oneDay, "7": text.week, "30": text.month, custom: text.custom };
  const preset = !range
    ? "1"
    : end === today && (days.length === 7 || days.length === 30)
      ? String(days.length)
      : "custom";

  function field(label: string, day: string, min: string, max: string, select: (date: string) => void) {
    return html`<label>
      <small>${label}</small>
      ${format.shortDay.format(new Date(day))}
      <input
        type="date"
        aria-label=${label}
        min=${min}
        max=${max}
        .value=${day}
        @change=${(event: Event) => {
          const input = event.target as HTMLInputElement;
          if (input.value.length !== 10 || input.value < min || input.value > max) input.value = day;
          else select(input.value);
        }}
      />
    </label>`;
  }

  // The arrows page by the shown span, stopping at the first day with history and at today.
  return html`<div class="calendar" ?range=${range}>
    <button
      aria-label=${text.previous}
      ?disabled=${start <= lowest}
      @click=${() => {
        navigate([shift(end, -days.length), shift(lowest, days.length - 1)].sort()[1], days.length);
      }}
    >
      ${icon(mdiChevronLeft)}
    </button>
    ${
      range
        ? field(text.start, start, earliest < lowest ? lowest : earliest, shift(end, -1), (date) => {
            navigate(end, lengthInDays(date, end));
          })
        : null
    }
    ${
      range
        ? field(text.end, end, [shift(start, 1), shift(lowest, days.length - 1)].sort()[0], today, (date) => {
            const count = lengthInDays(start, date);
            navigate(date, count >= 2 && count <= 30 ? count : days.length);
          })
        : html`<route-timeline-month
            .value=${end}
            .min=${lowest}
            .importable=${first !== undefined}
            .max=${today}
            .label=${text.date}
            .format=${format}
            .text=${text}
            .loader=${distances}
            @select=${(event: CustomEvent<string>) => {
              navigate(event.detail, 1);
            }}
          ></route-timeline-month>`
    }
    <button
      aria-label=${text.next}
      ?disabled=${end === today}
      @click=${() => {
        navigate([shift(end, days.length), today].sort()[0], days.length);
      }}
    >
      ${icon(mdiChevronRight)}
    </button>
    <label class="range">
      ${icon(mdiCalendarRange)}<span>${range ? format.span(days.length) : text.range}</span>
      <select
        aria-label=${text.range}
        title=${text.range}
        @change=${(event: Event) => {
          const choice = (event.target as HTMLSelectElement).value;
          // One day keeps the shown end date and a custom range keeps the shown days, or adds the day before one;
          // the presets end today.
          if (choice === "1") navigate(end, 1);
          else if (choice === "custom") navigate(end, range ? days.length : 2);
          else navigate(today, Number(choice));
        }}
      >
        ${Object.entries(presets).map(
          ([value, label]) => html`<option value=${value} ?selected=${value === preset}>${label}</option>`,
        )}
      </select>
    </label>
  </div>`;
}

function lengthInDays(start: string, end: string) {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
}
