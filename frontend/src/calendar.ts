import "./month";

import { mdiChevronLeft, mdiChevronRight } from "@mdi/js";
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
  // The arrows page by the shown span, stopping at the first day with history and at today.
  return html`<div class="calendar">
    <button
      aria-label=${text.previous}
      ?disabled=${start <= lowest}
      @click=${() => {
        navigate([shift(end, -days.length), shift(lowest, days.length - 1)].sort()[1], days.length);
      }}
    >
      ${icon(mdiChevronLeft)}
    </button>
    <route-timeline-month
      .value=${end}
      .start=${start}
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
      @range=${({ detail }: CustomEvent<{ end: string; count: number }>) => {
        navigate(detail.end, detail.count);
      }}
    ></route-timeline-month>
    <button
      aria-label=${text.next}
      ?disabled=${end === today}
      @click=${() => {
        navigate([shift(end, days.length), today].sort()[0], days.length);
      }}
    >
      ${icon(mdiChevronRight)}
    </button>
  </div>`;
}
