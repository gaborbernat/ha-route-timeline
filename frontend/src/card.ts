import "./map";
import "./editor";

import {
  mdiAccountMultiple,
  mdiBike,
  mdiBus,
  mdiCalendarMonthOutline,
  mdiCar,
  mdiChevronDown,
  mdiChevronLeft,
  mdiChevronRight,
  mdiChevronUp,
  mdiCrosshairsGps,
  mdiLayersOutline,
  mdiMapMarker,
  mdiMapMarkerPath,
  mdiMapOutline,
  mdiRun,
  mdiTrain,
  mdiWalk,
} from "@mdi/js";
import { html, LitElement } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";

import type { Config } from "./editor";
import { dates, type Hass, History, type Row, type Tracker } from "./history";
import { formatters, messages } from "./locale";
import type { LocationMarker, RouteMap } from "./map";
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
  private highlight?: Row;
  private folded = false;
  private mapHidden = false;

  private midnight?: number;
  private today = "";
  private history?: History;
  private trackers = new Map<string, Tracker>();
  private places?: Places;
  private format!: ReturnType<typeof formatters>;
  private text = messages();

  set layout(value: string) {
    this.toggleAttribute("panel", value === "panel");
  }

  setConfig(config: Config) {
    const count = config.days ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 30) throw Error(this.text.invalidDays);
    this.config = config;
    this.filter = "";
    this.folded = config.collapsed === "timeline";
    this.mapHidden = config.collapsed === "map";
    this.satellite = false;
    this.restart();
  }

  set hass(value: Hass) {
    const previous = this.instance;
    const changed = previous?.connection !== value.connection || previous.config.time_zone !== value.config.time_zone;
    const restored = previous?.connected === false && value.connected;
    const languageChanged = previous?.language !== value.language;
    const themeChanged = previous?.themes?.darkMode !== value.themes?.darkMode;
    const unitsChanged = previous?.config.unit_system.length !== value.config.unit_system.length;
    if (changed || languageChanged || unitsChanged || previous.locale?.time_format !== value.locale?.time_format) {
      this.format = formatters(value, this.config?.distance_unit);
      this.text = messages(value.language);
      this.requestUpdate();
    }
    this.instance = value;
    if (changed) this.restart();
    else {
      if (restored) this.history?.reconnect(this.selected);
      if ((restored || languageChanged || themeChanged || unitsChanged) && this.history && this.config) {
        const map = this.renderRoot.querySelector("route-timeline-map");
        if (!map) return;
        void map.start(value, this.config, this.text);
        map.toggle(this.satellite);
        this.draw();
      } else if (previous.states !== value.states) {
        for (const entity of this.trackers.keys()) {
          const before = previous.states[entity]?.attributes;
          const after = value.states[entity]?.attributes;
          if (before?.friendly_name !== after?.friendly_name || before?.entity_picture !== after?.entity_picture) {
            this.draw();
            break;
          }
        }
      }
    }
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
    window.clearInterval(this.midnight);
    this.history?.stop();
    this.history = undefined;
    this.trackers.clear();
    this.places?.show([]);
  }

  private restart() {
    this.disconnect();
    if (!this.isConnected || !this.instance || !this.config) return;
    const hass = this.instance;
    const config = this.config;
    this.highlight = undefined;
    this.format = formatters(hass, config.distance_unit);
    const timeZone = hass.config.time_zone;
    const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone });
    this.selected = this.today = calendar.format(new Date());
    this.midnight = window.setInterval(() => {
      const day = calendar.format(new Date());
      if (this.today === day) return;
      const follow = this.selected === this.today;
      this.today = day;
      if (follow) this.navigate(day);
      else this.draw();
    }, 60000);
    this.places = config.google_places
      ? new Places(hass, () => {
          this.requestUpdate();
        })
      : undefined;
    let initial = true;
    const history = new History(hass, config, () => {
      const fit = initial && history.hasInitialRoutes;
      if (fit) initial = false;
      this.draw(fit);
    });
    this.history = history;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      if (this.history !== history) return;
      void this.routeMap.start(hass, config, this.text);
      this.routeMap.toggle(this.satellite);
      void history.start(this.selected);
    });
  }

  private get routeMap() {
    return this.renderRoot.querySelectorAll<RouteMap>("route-timeline-map")[0];
  }

  private navigate(date: string) {
    if (!date) return;
    this.selected = date;
    this.highlight = undefined;
    this.filter = "";
    this.history?.navigate(date);
  }

  private draw(force = false) {
    if (!this.history || !this.instance) return;
    this.trackers = this.history.trackers;
    if (this.filter && !this.trackers.has(this.filter)) this.filter = "";
    const rows = this.history.range.flatMap((date) => this.visible(date));
    this.highlight = rows.find(
      (row) => row.entity === this.highlight?.entity && row.segment.start === this.highlight.segment.start,
    );
    const markers: LocationMarker[] = [];
    const today = this.history.groups.get(this.today);
    if (!this.config?.hide_current_location && !this.highlight && today) {
      for (const tracker of today.trackers) {
        const { entity, color } = tracker;
        if (this.filter && this.filter !== entity) continue;
        const { longitude, latitude } = this.instance.states[entity]?.attributes ?? {};
        if (
          typeof longitude === "number" &&
          typeof latitude === "number" &&
          Math.abs(latitude) <= 90 &&
          Math.abs(longitude) <= 180 &&
          (longitude !== 0 || latitude !== 0)
        )
          markers.push({ name: this.trackerName(tracker), color, position: [longitude, latitude] });
      }
    }
    this.routeMap.draw({ rows, highlight: this.highlight, markers, states: this.instance.states }, force);
    this.places?.show(rows);
    this.requestUpdate();
  }

  private trackerName({ entity, name }: Tracker) {
    return name ?? this.instance?.states[entity]?.attributes.friendly_name ?? entity;
  }

  private visible(date: string) {
    return (this.history?.groups.get(date)?.rows ?? []).filter((row) => !this.filter || row.entity === this.filter);
  }
  protected render() {
    const text = this.text;
    if (!this.history || !this.config) return html`<article>${text.waiting}</article>`;
    const error = this.history.error(text);
    const days = [...this.history.range];
    if (!this.config.reverse_timeline_order) days.reverse();
    const config = this.config;
    const dimensions = {
      "--height": config.map_height_px ? String(config.map_height_px) + "px" : undefined,
      "--width": config.timeline_width ? String(config.timeline_width) + "px" : undefined,
    };
    return html`<article
      ?ampm=${this.format.clock.resolvedOptions().hour12}
      ?grouped=${config.group_by_tracker}
      ?dark=${this.instance?.themes?.darkMode}
      class=${config.layout ?? "auto"}
      ?folded=${this.folded}
      ?map-hidden=${this.mapHidden}
      style=${styleMap(dimensions)}
    >
      <route-timeline-map .insets=${this.insets}></route-timeline-map>
      <aside>
        <header>
          <h2>${icon(mdiMapMarkerPath)}${config.title ?? text.title}</h2>
          <div class="calendar">
            <button
              aria-label=${text.previous}
              @click=${() => {
                this.navigate(dates(this.selected, 2)[1]);
              }}
            >
              ${icon(mdiChevronLeft)}
            </button>
            <label
              >${icon(mdiCalendarMonthOutline)}${this.format.day.format(new Date(this.selected))}
              <input
                type="date"
                aria-label=${text.end}
                .value=${this.selected}
                @change=${(event: Event) => {
                  this.navigate((event.target as HTMLInputElement).value);
                }}
              />
            </label>
            <button
              aria-label=${text.next}
              @click=${() => {
                const next = new Date(this.selected);
                next.setUTCDate(next.getUTCDate() + 1);
                this.navigate(next.toISOString().slice(0, 10));
              }}
            >
              ${icon(mdiChevronRight)}
            </button>
          </div>
          <div class="tools">
            ${
              config.satellite_tile_url
                ? html`<button
                    aria-label=${text.satellite}
                    title=${text.satellite}
                    aria-pressed=${this.satellite}
                    @click=${() => {
                      this.satellite = !this.satellite;
                      this.routeMap.toggle(this.satellite);
                      this.requestUpdate();
                    }}
                  >
                    ${icon(mdiLayersOutline)}
                  </button>`
                : null
            }
            <button
              aria-label=${text.map}
              aria-expanded=${!this.mapHidden}
              @click=${() => {
                this.mapHidden = !this.mapHidden;
                this.folded = false;
                this.requestUpdate();
              }}
            >
              ${icon(mdiMapOutline)}
            </button>
            <button
              aria-label=${text.title}
              aria-expanded=${!this.folded}
              @click=${() => {
                this.folded = !this.folded;
                this.mapHidden = false;
                this.requestUpdate();
              }}
            >
              ${icon(this.folded ? mdiChevronDown : mdiChevronUp)}
            </button>
          </div>
        </header>
        <nav>
          ${this.chip("", text.all)}
          ${[...this.trackers.values()].map((row) => this.chip(row.entity, this.trackerName(row), row.color))}
        </nav>
        <section>
          ${error ? html`<p role="alert">${error}</p>` : null}
          ${repeat(
            days,
            (day) => day,
            (day) => this.day(day),
          )}
          ${this.history.loading ? html`<p role="status">${text.loading}</p>` : null}
        </section>
      </aside>
      <button
        class="fit"
        aria-label=${text.fit}
        @click=${() => {
          this.highlight = undefined;
          this.draw(true);
        }}
      >
        ${icon(mdiCrosshairsGps)}
      </button>
    </article>`;
  }

  private readonly insets = () => {
    const panel = this.renderRoot.querySelectorAll("aside")[0].getBoundingClientRect();
    const map = this.routeMap.getBoundingClientRect();
    const inset = this.config?.layout !== "horizontal" && panel.top < map.bottom ? panel.width + 16 : 0;
    return document.documentElement.dir === "rtl" ? { left: 38, right: 38 + inset } : { left: 38 + inset, right: 38 };
  };

  private chip(id: string, name: string, color?: string) {
    const picture = this.instance?.states[id]?.attributes.entity_picture;
    const avatar = picture ? html`<img alt="" src=${picture} />` : name.slice(0, 1);
    return html`<button
      aria-pressed=${id === this.filter}
      aria-label=${name}
      style=${styleMap({ "--track": color })}
      @click=${() => {
        this.filter = id;
        this.highlight = undefined;
        this.draw(true);
      }}
    >
      ${color ? html`<i>${avatar}</i>` : icon(mdiAccountMultiple)}${name}
    </button>`;
  }

  private day(day: string) {
    if (!this.history?.groups.has(day)) return null;
    const rows = this.visible(day);
    const total = rows.reduce((sum, { segment }) => sum + ("distance_m" in segment ? segment.distance_m : 0), 0);
    const visible = this.config?.hide_moving ? rows.filter(({ segment }) => "center" in segment) : rows;
    const groups = Map.groupBy(visible, (row) => (this.config?.group_by_tracker ? row.entity : ""));
    const heading =
      this.history.range.length === 1
        ? html`<span class="count"
            >${icon(mdiMapMarker)}${rows.filter(({ segment }) => "center" in segment).length}</span
          >`
        : html`<time datetime=${day}>${this.format.day.format(new Date(day))}</time>`;
    return html`<details open>
      <summary>
        ${heading}
        <span>${total ? this.format.distance(total) : ""}</span>${icon(mdiChevronDown)}
      </summary>
      ${
        visible.length
          ? [...groups].map(
              ([entity, items]) =>
                html`<div>${entity ? this.groupHeading(items[0]) : null} ${items.map((row) => this.row(row))}</div>`,
            )
          : html`<p>${this.text.empty}</p>`
      }
    </details>`;
  }

  private groupHeading(tracker: Tracker) {
    return html`<h3 style=${styleMap({ "--track": tracker.color })}>${this.trackerName(tracker)}</h3>`;
  }

  private row(row: Row) {
    const { segment, color } = row;
    const stay = "center" in segment;
    const title = stay
      ? (segment.zone ?? this.places?.name(segment.center) ?? segment.place ?? this.text.stop)
      : (segment.activity ?? this.text.trip);
    const custom = stay ? undefined : this.config?.activity_icon_map?.[title];
    return html`<button
      class="row"
      aria-pressed=${this.highlight === row}
      style=${styleMap({ "--track": this.config?.timeline_use_entity_color === false ? undefined : color })}
      @click=${() => {
        this.highlight = this.highlight === row ? undefined : row;
        this.draw(true);
      }}
    >
      <time
        >${this.format.clock.format(segment.start * 1000)}<small
          >${this.format.clock.format(segment.end * 1000)}</small
        ></time
      >
      <i class=${stay ? "stay" : "trip"}
        >${custom ? html`<ha-icon .icon=${custom}></ha-icon>` : icon(stay ? mdiMapMarker : activityIcon(title))}</i
      >
      <span
        ><strong>${title}</strong
        >${this.config?.group_by_tracker ? null : html`<small>${this.trackerName(row)}</small>`}</span
      >
      <span class="stats"
        >${this.format.duration(segment.end - segment.start)}
        ${stay ? null : html`<small>${this.format.distance(segment.distance_m)}</small>`}
      </span>
    </button>`;
  }
}

function icon(path: string) {
  return html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${path}></path></svg>`;
}

function activityIcon(activity: string) {
  const icons: Partial<Record<string, string>> = {
    bike: mdiBike,
    cycling: mdiBike,
    walking: mdiWalk,
    running: mdiRun,
    driving: mdiCar,
    train: mdiTrain,
    bus: mdiBus,
  };
  return icons[activity.toLowerCase()] ?? mdiMapMarkerPath;
}

customElements.define("route-timeline-card", RouteTimeline);

const dashboard = window as Window & { customCards?: { type: string; name: string; description: string }[] };
dashboard.customCards ??= [];
dashboard.customCards.push({
  type: "route-timeline-card",
  name: "Route Timeline",
  get description() {
    return messages().title;
  },
});

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-card": RouteTimeline;
  }
}
