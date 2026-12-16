import { mdiCalendarMonthOutline, mdiChevronLeft, mdiChevronRight } from "@mdi/js";
import { css, html, LitElement } from "lit";

import { dates, shift } from "./history";
import { icon } from "./icon";
import type { formatters, Messages } from "./locale";

// Meters traveled on each day of a range, or nothing when the integration cannot say.
export type Distances = (start: string, end: string) => Promise<Record<string, number> | undefined>;

export class MonthPicker extends LitElement {
  static styles = css`
    :host {
      position: relative;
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
      inset-inline-start: 50%;
      translate: -50%;
      width: min(320px, 92cqi);
      padding: 8px;
      background: var(--paper);
      color: var(--primary-text-color, #192f40);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: 0 6px 24px #0003;
    }
    :host(:dir(rtl)) [role="dialog"] {
      translate: 50%;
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
    .grid button[aria-pressed="true"] {
      background: var(--accent);
      color: var(--paper);
    }
    .grid button[aria-pressed="true"] small {
      color: inherit;
    }
    @media (pointer: coarse) {
      button {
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
    min: { attribute: false },
    max: { attribute: false },
    label: { attribute: false },
    format: { attribute: false },
    text: { attribute: false },
  };
  declare value: string;
  declare min: string;
  declare max: string;
  declare label: string;
  declare format: ReturnType<typeof formatters>;
  declare text: Messages;
  private distances!: Distances;
  private open = false;
  private month = "";
  private known = new Map<string, number>();
  private loaded = new Set<string>();

  // A new tracker filter or history changes the distances, so the card swaps in a new loader.
  set loader(distances: Distances) {
    if (distances === this.distances) return;
    this.distances = distances;
    this.known.clear();
    this.loaded.clear();
  }

  private readonly close = (event: Event) => {
    if (event instanceof KeyboardEvent ? event.key !== "Escape" : event.composedPath().includes(this)) return;
    this.toggle(false);
  };

  private toggle(open: boolean) {
    this.open = open;
    for (const type of ["pointerdown", "keydown"]) {
      if (open) window.addEventListener(type, this.close);
      else window.removeEventListener(type, this.close);
    }
    if (open) {
      this.month = this.value.slice(0, 8) + "01";
      void this.load();
    }
    this.requestUpdate();
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.toggle(false);
  }

  // The grid always shows six weeks starting on the locale's first weekday.
  private get days() {
    const first = new Date(this.month);
    const weekStart = firstWeekday(this.format.day.resolvedOptions().locale);
    const start = shift(this.month, -((first.getUTCDay() - weekStart + 7) % 7));
    return dates(shift(start, 41), 42).reverse();
  }

  private async load() {
    const month = this.month;
    const days = this.days;
    if (this.loaded.has(month)) return;
    this.loaded.add(month);
    const distances = await this.distances(days[0], days[41]);
    for (const [day, meters] of Object.entries(distances ?? {})) this.known.set(day, meters);
    this.requestUpdate();
  }

  private move(months: number) {
    const date = new Date(this.month);
    date.setUTCMonth(date.getUTCMonth() + months);
    this.month = date.toISOString().slice(0, 10);
    void this.load();
    this.requestUpdate();
  }

  protected render() {
    return html`<button
        class="trigger"
        aria-label=${this.label}
        aria-haspopup="dialog"
        aria-expanded=${this.open}
        @click=${() => {
          this.toggle(!this.open);
        }}
      >
        ${icon(mdiCalendarMonthOutline)}${this.format.day.format(new Date(this.value))}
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
    return html`<div role="dialog" aria-label=${this.label}>
      <header>
        <button
          aria-label=${this.text.previousMonth}
          ?disabled=${this.month <= this.min}
          @click=${() => {
            this.move(-1);
          }}
        >
          ${icon(mdiChevronLeft)}
        </button>
        <span aria-live="polite">${title.format(new Date(this.month))}</span>
        <button
          aria-label=${this.text.nextMonth}
          ?disabled=${this.month.slice(0, 7) >= this.max.slice(0, 7)}
          @click=${() => {
            this.move(1);
          }}
        >
          ${icon(mdiChevronRight)}
        </button>
      </header>
      <div class="grid">
        ${days.slice(0, 7).map((day) => {
          const date = new Date(day);
          return html`<abbr title=${long.format(date)}>${weekday.format(date)}</abbr>`;
        })}
        ${days.map((day) => {
          const meters = this.known.get(day) ?? 0;
          const name = this.format.day.format(new Date(day));
          return html`<button
            class=${(day.startsWith(month) ? "" : "outside ") + (meters ? "moved" : "")}
            aria-pressed=${day === this.value}
            aria-label=${meters ? name + ", " + this.format.distance(meters) : name}
            ?disabled=${day < this.min || day > this.max}
            @click=${() => {
              this.toggle(false);
              this.dispatchEvent(new CustomEvent("select", { detail: day }));
            }}
          >
            ${Number(day.slice(8))}<small>${meters ? this.format.compact(meters) : null}</small>
          </button>`;
        })}
      </div>
    </div>`;
  }
}
customElements.define("route-timeline-month", MonthPicker);

// Browsers without Intl week data fall back to Monday, the ISO 8601 first day.
function firstWeekday(locale: string) {
  const week = (new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number } }).getWeekInfo?.();
  return (week?.firstDay ?? 1) % 7;
}
