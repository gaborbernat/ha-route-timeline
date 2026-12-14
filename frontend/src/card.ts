import { LitElement, css, html } from "lit";
import { dates, distance, type Hass, type Row, type Tracks, type Visit } from "./history";
import "./map";
import type { RouteMap } from "./map";

import "./editor";
import type { Config } from "./editor";
const colors = ["#147d83", "#ad4c25", "#6d56b3", "#2977bf"];

class RouteTimeline extends LitElement {
  static getConfigElement() {
    return document.createElement("route-timeline-editor");
  }
  static getStubConfig() {
    return { days: 1 };
  }
  static styles = css`
    :host {
      display: block;
      color: var(--primary-text-color, #142f34);
      font: 14px system-ui;
    }
    article {
      background: var(--ha-card-background, var(--card-background-color, white));
      border: 1px solid var(--divider-color, #d4e1e1);
      border-radius: var(--ha-card-border-radius, 14px);
      overflow: hidden;
      container-type: inline-size;
    }
    header,
    nav,
    button,
    .row {
      display: flex;
      align-items: center;
      gap: 9px;
    }
    header {
      padding: 14px 16px;
      flex-wrap: wrap;
    }
    h2 {
      font-size: 19px;
      margin: 0 auto 0 0;
      font-weight: 600;
    }
    button,
    input {
      font: inherit;
      color: inherit;
      background: transparent;
      border: 1px solid var(--divider-color, #d4e1e1);
      border-radius: 9px;
      padding: 8px;
      cursor: pointer;
    }
    button:hover,
    button[aria-pressed="true"] {
      background: var(--secondary-background-color, #edf4f4);
    }
    header button[aria-label] {
      min-width: 36px;
      justify-content: center;
      font-size: 22px;
      line-height: 20px;
    }
    nav button[aria-pressed="true"] {
      color: var(--text-primary-color, white);
      background: var(--primary-color, #194f54);
    }
    nav {
      padding: 0 16px 12px;
      overflow: auto;
    }
    nav button {
      border-radius: 24px;
      padding: 7px 13px;
      white-space: nowrap;
    }
    i {
      width: 10px;
      height: 10px;
      display: inline-block;
      background: var(--dot);
      border-radius: 50%;
      flex: none;
    }
    main {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(275px, 34%);
      height: clamp(410px, 70vh, 960px);
    }
    section {
      overflow: auto;
      padding: 0 12px 12px;
    }
    summary {
      font-weight: 600;
      cursor: pointer;
      padding: 13px 6px;
    }
    .row {
      padding: 12px 6px;
      width: 100%;
      text-align: left;
      border: none;
      border-top: 1px solid var(--divider-color, #d4e1e1);
      border-radius: 0;
    }
    time,
    small {
      font-size: 12px;
      color: var(--secondary-text-color, #516365);
      font-variant-numeric: tabular-nums;
    }
    strong,
    small {
      display: block;
      overflow-wrap: anywhere;
    }
    small {
      margin-top: 4px;
    }
    p {
      margin: 12px;
    }
    @container (max-width:680px) {
      main {
        grid-template-columns: 100%;
        grid-template-rows: 42% 58%;
        height: 73vh;
      }
      header {
        gap: 5px;
      }
      h2 {
        width: 100%;
        margin-bottom: 4px;
      }
    }
  `;
  private config?: Config;
  private instance?: Hass;
  private selected = "";
  private filter = "";
  private satellite = false;
  private groups = new Map<string, Row[]>();
  private labels = new Map<string, string>();
  private queue = new Map<string, Visit>();
  private lookingUp = false;
  private generation = 0;
  private requests = new Map<string, number>();
  private unsubscribe?: () => Promise<void>;
  private error = "";
  private loading = false;
  private clock?: Intl.DateTimeFormat;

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
      this.instance?.connection !== value.connection || this.instance?.config.time_zone !== value.config.time_zone;
    this.instance = value;
    if (changed) this.restart();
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
    this.generation++;
    void this.unsubscribe?.().catch(() => undefined);
    this.unsubscribe = undefined;
    this.queue.clear();
    this.labels.clear();
  }

  private restart() {
    this.disconnect();
    if (!this.isConnected || !this.instance || !this.config) return;
    const hass = this.instance;
    const timeZone = hass.config.time_zone;
    this.clock = new Intl.DateTimeFormat(undefined, { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    this.selected = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(new Date());
    this.groups.clear();
    this.requestUpdate();
    void this.connect(hass, this.generation);
  }

  private get routeMap() {
    return this.renderRoot.querySelector<RouteMap>("route-timeline-map")!;
  }

  private async connect(hass: Hass, generation: number) {
    await this.updateComplete;
    if (generation !== this.generation) return;
    void this.routeMap.start(hass, this.config!);
    try {
      const unsubscribe = await hass.connection.subscribeMessage(
        (date) => {
          if (generation === this.generation && this.range.includes(date)) void this.load(date, generation);
        },
        { type: "route_timeline/subscribe" },
      );
      if (generation !== this.generation) {
        await unsubscribe();
        return;
      }
      this.unsubscribe = unsubscribe;
      await this.navigate(this.selected);
    } catch {
      if (generation === this.generation) {
        this.error = "Cannot subscribe. Check the integration and administrator access.";
        this.requestUpdate();
      }
    }
  }

  private get range() {
    return dates(this.selected, this.config?.days ?? 1);
  }

  private async navigate(date: string) {
    if (!date) return;
    this.selected = date;
    this.filter = "";
    const generation = this.generation;
    const requests = (this.requests = new Map<string, number>());
    const wanted = new Set(this.range);
    for (const date of this.groups.keys()) if (!wanted.has(date)) this.groups.delete(date);
    this.error = "";
    this.loading = true;
    this.draw();
    for (const day of this.range) {
      if (requests !== this.requests || generation !== this.generation) return;
      if (!this.groups.has(day)) await this.load(day, generation);
    }
    if (requests === this.requests && generation === this.generation) {
      this.loading = false;
      this.draw();
      this.requestUpdate();
    }
  }

  private async load(date: string, generation: number) {
    const requests = this.requests;
    const sequence = (requests.get(date) ?? 0) + 1;
    requests.set(date, sequence);
    const active = () =>
      generation === this.generation && requests === this.requests && requests.get(date) === sequence;
    try {
      const tracks = await this.instance!.callWS<Tracks>({ type: "route_timeline/day", date });
      if (!active()) return;
      const rows: Row[] = [];
      const entities: NonNullable<Config["entities"]> =
        this.config?.entities ?? Object.keys(tracks).map((entity) => ({ entity }));
      entities.forEach(({ entity, name, color }, index) => {
        for (const segment of tracks[entity] ?? []) {
          rows.push({
            entity,
            name: name ?? this.instance!.states[entity]?.attributes.friendly_name ?? entity,
            color: color ?? colors[index % colors.length],
            segment,
          });
        }
      });
      rows.sort((a, b) => a.segment.start - b.segment.start);
      if (this.config?.reverse_timeline_order) rows.reverse();
      this.groups.set(date, rows);
      if (this.loading && this.groups.size > 1) return;
      this.draw();
    } catch {
      if (active()) {
        this.error = "Unable to load " + date;
        this.requestUpdate();
      }
    }
  }

  private draw() {
    const rows = this.range.flatMap((date) => this.visible(date));
    this.routeMap.draw(rows);
    this.requestUpdate();
    if (!this.config?.google_places) return;
    this.queue.clear();
    for (const { segment } of rows) {
      if ("center" in segment && !segment.zone) this.queue.set(segment.center.join(","), segment);
    }
    void this.lookup();
  }

  private visible(date: string) {
    return (this.groups.get(date) ?? []).filter((row) => !this.filter || row.entity === this.filter);
  }

  private async lookup() {
    if (this.lookingUp) return;
    this.lookingUp = true;
    try {
      for (const [key, visit] of this.queue) {
        this.queue.delete(key);
        if (this.labels.has(key)) continue;
        const generation = this.generation;
        const [longitude, latitude] = visit.center;
        const place = await this.instance!.callWS<{ name: string } | null>({
          type: "google_places/nearby",
          latitude,
          longitude,
        }).catch(() => null);
        if (generation === this.generation) {
          this.labels.set(key, place?.name ?? "");
          if (place) this.requestUpdate();
        }
      }
    } finally {
      this.lookingUp = false;
    }
  }

  protected render() {
    if (!this.selected) return html`<article>Waiting for Home Assistant</article>`;
    const entities = new Map<string, Row>();
    for (const rows of this.groups.values()) for (const row of rows) entities.set(row.entity, row);
    const days = this.range;
    if (!this.config?.reverse_timeline_order) days.reverse();
    return html`<article>
      <header>
        <h2>Route timeline</h2>
        <button aria-label="Previous day" @click=${() => this.navigate(dates(this.selected, 2)[1])}>‹</button>
        <input
          type="date"
          aria-label="End date"
          .value=${this.selected}
          @change=${(event: Event) => this.navigate((event.target as HTMLInputElement).value)}
        />
        <button
          aria-label="Next day"
          @click=${() => {
            const next = new Date(this.selected);
            next.setUTCDate(next.getUTCDate() + 1);
            return this.navigate(next.toISOString().slice(0, 10));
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
          ${this.error ? html`<p role="alert">${this.error}</p>` : null}
          ${days.map((day) =>
            this.groups.has(day)
              ? html`<details open>
                  <summary>${day}</summary>
                  ${this.visible(day).length ? this.visible(day).map((row) => this.row(row)) : html`<p>No trips or stops</p>`}
                </details>`
              : null,
          )}
          ${this.loading ? html`<p role="status">Loading history…</p>` : null}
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
      ? segment.zone || this.labels.get(segment.center.join(",")) || segment.place || "Stop"
      : segment.activity || "Trip";
    const detail = stay
      ? Math.round((segment.end - segment.start) / 60) + " min"
      : distance(segment.distance_m, this.instance!.config.unit_system.length);
    return html`<button class="row" @click=${() => this.routeMap.fit([row])}>
      <time>${this.clock!.format(segment.start * 1000)}<br />${this.clock!.format(segment.end * 1000)}</time>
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
