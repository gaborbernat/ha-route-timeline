import { mdiCalendarMonthOutline, mdiChevronLeft, mdiChevronRight } from "@mdi/js";
import { css, html, LitElement } from "lit";

import { dates, shift } from "./history";
import { icon } from "./icon";
import type { formatters, Messages } from "./locale";

// Meters traveled on each day of a range, or nothing when the request failed and is worth trying again.
export type Distances = (start: string, end: string) => Promise<Record<string, number> | undefined>;

export const integration = "/config/integrations/integration/route_timeline";

// Home Assistant's router follows this event, so the dashboard switches pages without a reload; a modified click opens
// a tab as any link does.
export function follow(event: MouseEvent) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return false;
  event.preventDefault();
  window.history.pushState(null, "", integration);
  window.dispatchEvent(new CustomEvent("location-changed"));
  return true;
}

// Fewer meters than this are GPS drift, not a trip worth marking.
const moved = 50;

export class MonthPicker extends LitElement {
  static styles = css`
    :host {
      display: flex;
      flex: 1;
      min-width: 0;
    }
    button {
      font: inherit;
      color: inherit;
      cursor: pointer;
      background: transparent;
      border: none;
      padding: 0;
      border-radius: 10px;
      min-height: 36px;
      min-width: 36px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
    }
    button:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: -2px;
    }
    button:disabled {
      cursor: default;
      opacity: 0.35;
    }
    svg {
      width: 20px;
      height: 20px;
      fill: currentColor;
      flex: none;
    }
    .trigger {
      flex: 1;
      min-width: 0;
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .trigger svg {
      width: 17px;
      color: var(--subtle);
    }
    [role="dialog"] {
      position: absolute;
      z-index: 3;
      top: calc(100% + 4px);
      inset-inline: 0;
      margin-inline: auto;
      width: min(320px, 100%);
      box-sizing: border-box;
      padding: 8px;
      background: var(--paper);
      color: var(--primary-text-color, #192f40);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: 0 6px 24px #0003;
    }
    [role="dialog"]:focus {
      outline: none;
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 650;
    }
    header button:dir(rtl) {
      transform: scaleX(-1);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 2px;
      text-align: center;
    }
    .grid abbr {
      padding: 6px 0 2px;
      color: var(--subtle);
      font-size: 11px;
      text-decoration: none;
    }
    .grid button {
      flex-direction: column;
      gap: 1px;
      min-height: 42px;
      font-variant-numeric: tabular-nums;
      font-size: 14px;
    }
    .grid button small {
      height: 12px;
      color: var(--accent);
      font-size: 10px;
      font-weight: 600;
    }
    .grid button.moved small::before {
      content: "";
      display: inline-block;
      width: 5px;
      height: 5px;
      margin-inline-end: 2px;
      border-radius: 50%;
      background: currentColor;
      vertical-align: middle;
    }
    .grid button.outside {
      color: var(--subtle);
    }
    .grid button[aria-pressed="true"]:not(.within) {
      background: var(--accent);
      color: var(--paper);
    }
    .grid button[aria-pressed="true"]:not(.within) small {
      color: inherit;
    }
    .grid button.within {
      background: color-mix(in srgb, var(--accent) 14%, transparent);
    }
    .presets {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 6px;
      padding-top: 6px;
      border-top: 1px solid var(--border);
    }
    .presets button {
      flex: 1 1 auto;
      padding-inline: 10px;
      font-size: 13px;
      font-weight: 600;
      color: var(--subtle);
      white-space: nowrap;
    }
    .presets button[aria-pressed="true"] {
      background: var(--tint, color-mix(in srgb, var(--accent) 12%, transparent));
      color: var(--accent);
    }
    .fields {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 6px;
    }
    .fields label {
      display: grid;
      gap: 2px;
      font-size: 12px;
      color: var(--subtle);
    }
    .fields input {
      min-width: 0;
      min-height: 36px;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: none;
      color: var(--primary-text-color, #192f40);
      font: inherit;
      font-size: 14px;
    }
    .import {
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 8px 4px 2px;
      color: var(--subtle);
      font-size: 12px;
      text-align: center;
    }
    @media (pointer: coarse) {
      button,
      .import {
        min-height: 44px;
        min-width: 44px;
      }
    }
    @media (hover: hover) {
      button:not(:disabled, [aria-pressed="true"]):hover {
        background: color-mix(in srgb, currentColor 6%, transparent);
      }
    }
  `;
  static properties = {
    value: { attribute: false },
    start: { attribute: false },
    min: { attribute: false },
    max: { attribute: false },
    label: { attribute: false },
    importable: { attribute: false },
    format: { attribute: false },
    text: { attribute: false },
  };
  // The shown span: its last day is the value and its first the start, the same day for one day.
  declare value: string;
  declare start: string;
  declare min: string;
  declare max: string;
  declare label: string;
  declare importable: boolean;
  declare format: ReturnType<typeof formatters>;
  declare text: Messages;
  private distances!: Distances;
  private open = false;
  // Custom range shows its date fields even while the shown span matches a preset.
  private custom = false;
  private month = "";
  private focused = "";
  private known = new Map<string, number>();
  private loaded = new Set<string>();
  private loading = new Set<string>();
  // Counts the changes to the distances, so an answer that a change overtook is asked for again.
  private version = 0;

  // Another tracker filter shows other distances, so the card hands over a loader for it.
  set loader(distances: Distances) {
    if (distances === this.distances) return;
    this.distances = distances;
    this.known.clear();
    this.loaded.clear();
    this.version++;
    if (this.open) void this.load();
  }

  // The integration rebuilt a day, or every day for "*", so the months showing it load again.
  forget(day: string) {
    if (day === "*") this.loaded.clear();
    else
      for (const month of [-1, 0, 1].map((count) => months(day.slice(0, 8) + "01", count))) this.loaded.delete(month);
    this.version++;
    if (this.open) void this.load();
  }

  private readonly close = (event: Event) => {
    const inside = event.composedPath().includes(this);
    if (event instanceof KeyboardEvent ? event.key !== "Escape" || !inside : inside) return;
    this.toggle(false, event instanceof KeyboardEvent);
  };

  // Tabbing past the calendar closes it, as a press outside does.
  private readonly leave = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget instanceof Node && !this.renderRoot.contains(relatedTarget)) this.toggle(false);
  };

  private toggle(open: boolean, refocus = false) {
    this.open = open;
    this.custom = false;
    for (const type of ["pointerdown", "keydown"]) {
      if (open) window.addEventListener(type, this.close);
      else window.removeEventListener(type, this.close);
    }
    if (open) {
      this.month = this.value.slice(0, 8) + "01";
      this.focused = this.value;
      void this.load();
    }
    this.requestUpdate();
    if (open || refocus)
      void this.updateComplete.then(() => {
        this.renderRoot.querySelectorAll<HTMLElement>(open ? '.grid [tabindex="0"]' : ".trigger")[0].focus();
      });
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.toggle(false);
  }

  // The grid shows six weeks from the first weekday Home Assistant is set to, less the weeks still to come.
  private get days() {
    const first = new Date(this.month);
    const start = shift(this.month, -((first.getUTCDay() - this.format.weekStart + 7) % 7));
    const days = dates(shift(start, 41), 42).reverse();
    let count = days.length;
    while (days[count - 7] > this.max) count -= 7;
    return days.slice(0, count);
  }

  private async load() {
    const { month, days, version } = this;
    // Trackers keep moving today, so the month holding it is never taken as loaded.
    if ((this.loaded.has(month) && !days.includes(this.max)) || this.loading.has(month)) return;
    this.loading.add(month);
    const found = await this.distances(days[0], days[days.length - 1]);
    this.loading.delete(month);
    if (version !== this.version) {
      if (this.open) void this.load();
      return;
    }
    if (!found) return;
    this.loaded.add(month);
    for (const [day, meters] of Object.entries(found)) this.known.set(day, meters);
    this.requestUpdate();
  }

  private show(day: string) {
    this.focused = day < this.min ? this.min : day > this.max ? this.max : day;
    const month = this.focused.slice(0, 8) + "01";
    if (month !== this.month) {
      this.month = month;
      void this.load();
    }
    this.requestUpdate();
  }

  private move(count: number) {
    this.show(months(this.focused, count));
  }

  // A month button the move disables drops focus to the page, where Escape no longer reaches the calendar.
  private page(count: number, button: EventTarget | null) {
    this.move(count);
    void this.updateComplete.then(() => {
      if (button instanceof HTMLButtonElement && button.disabled)
        this.renderRoot.querySelectorAll<HTMLElement>('.grid [tabindex="0"]')[0].focus();
    });
  }

  // The keys of the ARIA date grid pattern; the arrows follow the reading direction.
  private readonly keys = (event: KeyboardEvent) => {
    const back = document.documentElement.dir === "rtl" ? 1 : -1;
    const steps: Record<string, number> = { ArrowLeft: back, ArrowRight: -back, ArrowUp: -7, ArrowDown: 7 };
    const pages = event.key === "PageUp" ? -1 : event.key === "PageDown" ? 1 : 0;
    if (!(event.key in steps) && !pages) return;
    event.preventDefault();
    if (pages) this.move(pages * (event.shiftKey ? 12 : 1));
    else this.show(shift(this.focused, steps[event.key]));
    void this.updateComplete.then(() => {
      this.renderRoot.querySelectorAll<HTMLElement>('.grid [tabindex="0"]')[0].focus();
    });
  };

  protected render() {
    const day =
      this.start === this.value
        ? this.format.day.format(new Date(this.value))
        : this.format.period(this.start, this.value);
    return html`<button
        class="trigger"
        aria-label=${this.label + ", " + day}
        aria-haspopup="dialog"
        aria-expanded=${this.open}
        @click=${() => {
          this.toggle(!this.open);
        }}
      >
        ${icon(mdiCalendarMonthOutline)}${day}
      </button>
      ${this.open ? this.grid() : null}`;
  }

  private grid() {
    const days = this.days;
    const month = this.month.slice(0, 7);
    const title = new Intl.DateTimeFormat(this.format.day.resolvedOptions().locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
    const weekday = new Intl.DateTimeFormat(this.format.day.resolvedOptions().locale, {
      weekday: "narrow",
      timeZone: "UTC",
    });
    const long = new Intl.DateTimeFormat(this.format.day.resolvedOptions().locale, {
      weekday: "long",
      timeZone: "UTC",
    });
    return html`<div role="dialog" aria-label=${this.label} tabindex="-1" @focusout=${this.leave}>
      <header>
        <button
          aria-label=${this.text.previousMonth}
          ?disabled=${this.month <= this.min}
          @click=${({ currentTarget }: MouseEvent) => {
            this.page(-1, currentTarget);
          }}
        >
          ${icon(mdiChevronLeft)}
        </button>
        <span aria-live="polite">${title.format(new Date(this.month))}</span>
        <button
          aria-label=${this.text.nextMonth}
          ?disabled=${this.month.slice(0, 7) >= this.max.slice(0, 7)}
          @click=${({ currentTarget }: MouseEvent) => {
            this.page(1, currentTarget);
          }}
        >
          ${icon(mdiChevronRight)}
        </button>
      </header>
      <div class="grid" @keydown=${this.keys}>
        ${days.slice(0, 7).map((day) => {
          const date = new Date(day);
          return html`<abbr title=${long.format(date)}>${weekday.format(date)}</abbr>`;
        })}
        ${days.map((day) => {
          const known = this.known.get(day) ?? 0;
          const meters = known < moved ? 0 : known;
          const name = this.format.day.format(new Date(day));
          return html`<button
            class=${[
              day.startsWith(month) ? "" : "outside",
              meters ? "moved" : "",
              day >= this.start && day < this.value ? "within" : "",
            ].join(" ")}
            aria-pressed=${day >= this.start && day <= this.value}
            tabindex=${day === this.focused ? 0 : -1}
            aria-label=${meters ? name + ", " + this.format.distance(meters) : name}
            ?disabled=${day < this.min || day > this.max}
            @click=${() => {
              this.toggle(false, true);
              this.dispatchEvent(new CustomEvent("select", { detail: day }));
            }}
          >
            ${Number(day.slice(8))}<small>${meters ? this.format.compact(meters) : null}</small>
          </button>`;
        })}
      </div>
      ${
        // The start of history is where someone looks for older days, so that is where importing them is offered.
        this.importable && this.month.slice(0, 7) === this.min.slice(0, 7)
          ? html`<a
              class="import"
              href=${integration}
              @click=${(event: MouseEvent) => {
                if (follow(event)) this.toggle(false);
              }}
              >${this.text.importOlder}</a
            >`
          : null
      }
      ${this.presets()}
    </div>`;
  }

  // The spans a calendar day can't pick: the last week or month, or any days between two dates.
  private presets() {
    const { text } = this;
    const count = lengthInDays(this.start, this.value);
    const preset = count > 1 && this.value === this.max && (count === 7 || count === 30) ? String(count) : "";
    const custom = this.custom || (count > 1 && !preset);
    const span = (days: number) => {
      this.toggle(false, true);
      this.dispatchEvent(new CustomEvent("range", { detail: { end: this.max, count: days } }));
    };
    return html`<div class="presets" role="group" aria-label=${text.range}>
        ${(
          [
            [7, text.week],
            [30, text.month],
          ] as const
        ).map(
          ([days, name]) =>
            html`<button
              value=${days}
              aria-pressed=${!this.custom && preset === String(days)}
              @click=${() => {
                span(days);
              }}
            >
              ${name}
            </button>`,
        )}
        <button
          value="custom"
          aria-pressed=${custom}
          @click=${() => {
            this.custom = true;
            // One day grows by the day before it, or by the day after at the start of history; history that begins
            // today has no other day, and a range keeps its days.
            const end = this.value === this.min ? shift(this.value, 1) : this.value;
            if (count === 1 && this.min < this.max)
              this.dispatchEvent(new CustomEvent("range", { detail: { end, count: 2 } }));
            this.requestUpdate();
          }}
        >
          ${text.custom}
        </button>
      </div>
      ${custom ? this.fields(count) : null}`;
  }

  // Both fields keep the span within 30 days, after the start of history and before today.
  private fields(count: number) {
    const { text, start, value: end, min, max } = this;
    const earliest = shift(end, -29);
    // A browser reports a change for each part of a typed date, so a field takes its date when left or on Enter.
    const field = (label: string, day: string, low: string, high: string, select: (date: string) => void) => {
      const commit = (event: Event) => {
        const input = event.target as HTMLInputElement;
        if (input.value.length !== 10 || input.value < low || input.value > high) input.value = day;
        else select(input.value);
      };
      return html`<label>
        <small>${label}</small>
        <input
          type="date"
          min=${low}
          max=${high}
          ?disabled=${low > high}
          .value=${day}
          @blur=${commit}
          @keydown=${(event: KeyboardEvent) => {
            if (event.key === "Enter") commit(event);
          }}
        />
      </label>`;
    };
    const range = (detail: { end: string; count: number }) => {
      this.dispatchEvent(new CustomEvent("range", { detail }));
    };
    return html`<div class="fields">
      ${field(text.start, start, earliest < min ? min : earliest, shift(end, -1), (date) => {
        range({ end, count: lengthInDays(date, end) });
      })}
      ${field(text.end, end, [shift(start, 1), shift(min, count - 1)].sort()[0], max, (date) => {
        const days = lengthInDays(start, date);
        range({ end: date, count: days >= 2 && days <= 30 ? days : count });
      })}
    </div>`;
  }
}

function lengthInDays(start: string, end: string) {
  return (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
}
customElements.define("route-timeline-month", MonthPicker);

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-month": MonthPicker;
  }
}

// The same day a number of months away, or the month's last day when it is shorter.
function months(day: string, count: number) {
  const [year, month, date] = day.split("-").map(Number);
  // Date.UTC reads years below 100 as 19xx, so the year is set on its own.
  const target = new Date(0);
  target.setUTCFullYear(year, month - 1 + count, 1);
  const last = new Date(target);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  target.setUTCDate(Math.min(date, last.getUTCDate()));
  return target.toISOString().slice(0, 10);
}
