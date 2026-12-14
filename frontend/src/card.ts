import "./map";
import "./editor";

import { html, LitElement } from "lit";

import type { Config } from "./editor";
import { dates, distance, type Hass, History, type Row } from "./history";
import type { RouteMap } from "./map";
import { Places } from "./places";
import { styles } from "./styles";

class RouteTimeline extends LitElement {
  static getConfigElement() {
    return document.createElement("route-timeline-editor");
  }
  static getStubConfig() {
    return { days: 1 };
  }
  static styles = styles;
  private config?: Config;
  private instance?: Hass;
  private selected = "";
  private filter = "";
  private satellite = false;
  private history?: History;
  private places?: Places;
  private clock!: Intl.DateTimeFormat;
  private unit = "";

  setConfig(config: Config) {
    const count = config.days ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 30) throw Error("Choose 1 to 30 days");
    this.config = config;
    this.filter = "";
    this.satellite = false;
    this.restart();
  }

  set hass(value: Hass) {
    const changed =
      this.instance?.connection !== value.connection || this.instance.config.time_zone !== value.config.time_zone;
    const restored = this.instance?.connected === false && value.connected;
    this.instance = value;
    this.unit = value.config.unit_system.length;
    if (changed) this.restart();
    else if (restored) this.history?.refresh();
  }

  connectedCallback() {
    super.connectedCallback();
    this.restart();
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    this.disconnect();
  }

  private disconnect() {
    this.history?.stop();
    this.history = undefined;
    this.places?.show([]);
  }

  private restart() {
    this.disconnect();
    if (!this.isConnected || !this.instance || !this.config) return;
    const hass = this.instance;
    const config = this.config;
    const timeZone = hass.config.time_zone;
    this.clock = new Intl.DateTimeFormat(undefined, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    this.selected = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date());
    this.places = config.google_places
      ? new Places(hass, () => {
          this.requestUpdate();
        })
      : undefined;
    const history = new History(hass, config, () => {
      this.draw();
    });
    this.history = history;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      if (this.history !== history) return;
      void this.routeMap.start(hass, config);
      void history.start(this.selected);
    });
  }

  private get routeMap() {
    return this.renderRoot.querySelectorAll<RouteMap>("route-timeline-map")[0];
  }

  private navigate(date: string) {
    if (!date) return;
    this.selected = date;
    this.filter = "";
    this.history?.navigate(date);
  }

  private draw() {
    if (!this.history) return;
    const rows = this.history.range.flatMap((date) => this.visible(date));
    this.routeMap.draw(rows);
    this.places?.show(rows);
    this.requestUpdate();
  }

  private visible(date: string) {
    return (this.history?.groups.get(date) ?? []).filter((row) => !this.filter || row.entity === this.filter);
  }
  protected render() {
    if (!this.history) return html`<article>Waiting for Home Assistant</article>`;
    const entities = new Map<string, Row>();
    for (const rows of this.history.groups.values()) for (const row of rows) entities.set(row.entity, row);
    const days = [...this.history.range];
    if (!this.config?.reverse_timeline_order) days.reverse();
    return html`<article>
      <header>
        <h2>Route timeline</h2>
        <button
          aria-label="Previous day"
          @click=${() => {
            this.navigate(dates(this.selected, 2)[1]);
          }}
        >
          ‹
        </button>
        <input
          type="date"
          aria-label="End date"
          .value=${this.selected}
          @change=${(event: Event) => {
            this.navigate((event.target as HTMLInputElement).value);
          }}
        />
        <button
          aria-label="Next day"
          @click=${() => {
            const next = new Date(this.selected);
            next.setUTCDate(next.getUTCDate() + 1);
            this.navigate(next.toISOString().slice(0, 10));
          }}
        >
          ›
        </button>
        ${
          this.config?.satellite_tile_url
            ? html`<button
                aria-pressed=${this.satellite}
                @click=${() => {
                  this.satellite = !this.satellite;
                  this.routeMap.toggle(this.satellite);
                  this.requestUpdate();
                }}
              >
                Satellite
              </button>`
            : null
        }
      </header>
      <nav>
        ${this.chip("", "All")}${[...entities.values()].map((row) => this.chip(row.entity, row.name, row.color))}
      </nav>
      <main>
        <route-timeline-map></route-timeline-map>
        <section>
          ${this.history.error ? html`<p role="alert">${this.history.error}</p>` : null}
          ${days.map((day) => {
            if (!this.history?.groups.has(day)) return null;
            const visible = this.visible(day);
            return html`<details open>
              <summary>${day}</summary>
              ${visible.length ? visible.map((row) => this.row(row)) : html`<p>No trips or stops</p>`}
            </details>`;
          })}
          ${this.history.loading ? html`<p role="status">Loading history…</p>` : null}
        </section>
      </main>
    </article>`;
  }

  private chip(id: string, name: string, color?: string) {
    return html`<button
      aria-pressed=${id === this.filter}
      @click=${() => {
        this.filter = id;
        this.draw();
      }}
    >
      ${color ? html`<i style=${"--dot:" + color}></i>` : null}${name}
    </button>`;
  }

  private row(row: Row) {
    const { segment, name, color } = row;
    const stay = "center" in segment;
    const title = stay
      ? (segment.zone ?? this.places?.name(segment.center) ?? segment.place ?? "Stop")
      : (segment.activity ?? "Trip");
    const detail = stay
      ? String(Math.round((segment.end - segment.start) / 60)) + " min"
      : distance(segment.distance_m, this.unit);
    return html`<button
      class="row"
      @click=${() => {
        this.routeMap.fit([row]);
      }}
    >
      <time>${this.clock.format(segment.start * 1000)}<br />${this.clock.format(segment.end * 1000)}</time>
      <i style=${"--dot:" + color}></i><span><strong>${title}</strong><small>${name} · ${detail}</small></span>
    </button>`;
  }
}
customElements.define("route-timeline-card", RouteTimeline);

const dashboard = window as Window & { customCards?: { type: string; name: string; description: string }[] };
dashboard.customCards ??= [];
dashboard.customCards.push({
  type: "route-timeline-card",
  name: "Route Timeline",
  description: "Trips and stops from location history",
});

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-card": RouteTimeline;
  }
}
