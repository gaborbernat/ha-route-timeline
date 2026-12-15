import { mdiCalendarMonthOutline, mdiCalendarRange, mdiChevronLeft, mdiChevronRight } from "@mdi/js";
import { html } from "lit";

import { icon } from "./icon";
import type { formatters, Messages } from "./locale";

const firstDay = "0002-01-01";

export function dateControls(
  days: string[],
  today: string,
  format: ReturnType<typeof formatters>,
  text: Messages,
  navigate: (end: string, count: number) => void,
) {
  const end = days[0];
  const start = days[days.length - 1];
  const range = days.length > 1;
  const earliest = shift(end, -29);

  function field(label: string, day: string, min: string, max: string, select: (date: string) => void) {
    return html`<label>
      ${range ? html`<small>${label}</small>` : icon(mdiCalendarMonthOutline)}
      ${(range ? format.shortDay : format.day).format(new Date(day))}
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

  return html`<div class="calendar" ?range=${range}>
    <button
      aria-label=${text.previous}
      ?disabled=${start === firstDay}
      @click=${() => {
        navigate(shift(end, -1), days.length);
      }}
    >
      ${icon(mdiChevronLeft)}
    </button>
    ${
      range
        ? field(text.start, start, earliest < firstDay ? firstDay : earliest, shift(end, -1), (date) => {
            navigate(end, lengthInDays(date, end));
          })
        : null
    }
    ${field(range ? text.end : text.date, end, shift(firstDay, days.length - 1), today, (date) => {
      const count = lengthInDays(start, date);
      navigate(date, range && count >= 2 && count <= 30 ? count : days.length);
    })}
    <button
      aria-label=${text.next}
      ?disabled=${end === today}
      @click=${() => {
        navigate(shift(end, 1), days.length);
      }}
    >
      ${icon(mdiChevronRight)}
    </button>
    <button
      class="range"
      ?disabled=${end === firstDay}
      aria-label=${text.range}
      title=${text.range}
      aria-pressed=${range}
      @click=${() => {
        navigate(end, range ? 1 : 2);
      }}
    >
      ${icon(mdiCalendarRange)}<span>${text.range}</span>
    </button>
  </div>`;
}

function shift(day: string, delta: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

function lengthInDays(start: string, end: string) {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
}
