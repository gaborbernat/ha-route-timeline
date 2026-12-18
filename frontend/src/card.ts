import "./map";
import "./editor";
import "./sparse";
import "./energy";
import "./immich";
import "./archive";

import {
  mdiAccountMultiple,
  mdiBike,
  mdiBus,
  mdiCar,
  mdiChartBar,
  mdiCheck,
  mdiChevronDown,
  mdiChevronUp,
  mdiCog,
  mdiCrosshairsGps,
  mdiDotsVertical,
  mdiDownload,
  mdiHistory,
  mdiMapMarker,
  mdiMapMarkerPath,
  mdiMapOutline,
  mdiRun,
  mdiTrain,
  mdiWalk,
} from "@mdi/js";
import { html, LitElement, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { styleMap } from "lit/directives/style-map.js";

import { type Bounds, dateControls, firstDay } from "./calendar";
import type { Config } from "./editor";
import { download, exportable } from "./export";
import { actions, badges, details, type RowContext } from "./extensions";
import { type Hass, History, type Row, type Segment, shift, type Tracker, type Visit } from "./history";
import { icon } from "./icon";
import { formatters, type Messages, messages } from "./locale";
import type { Layers, LocationMarker, RouteMap } from "./map";
import { mode, modeIcon, modeName } from "./modes";
import { type Distances, follow, integration } from "./month";
import { Places } from "./places";
import { shared } from "./rides";
import {
  applied,
  dashboard as standard,
  type Feature,
  groups,
  remember,
  remembered as viewed,
  shown,
  stored,
  type View,
} from "./settings";
import { styles } from "./styles";
import { totals } from "./summary";
import { samePlace } from "./visits";
import { forgetPlaces } from "./zones";

// Each card remembers its own layers, told apart by what it shows.
function storageKey(config: Config) {
  return "route-timeline-layers:" + JSON.stringify([config.title ?? "", config.entities?.map(({ entity }) => entity)]);
}

function remembered(config: Config): Layers {
  return { satellite: false, heatmap: false, points: false, ...(stored(storageKey(config)) as Partial<Layers>) };
}

// The card picker suggests the card before any card has loaded, so the trackers seen last are kept between visits.
const tracksKey = "route-timeline-tracks";

function knownTracks() {
  return (stored(tracksKey) ?? []) as string[];
}

class RouteTimeline extends LitElement {
  static getConfigElement() {
    return document.createElement("route-timeline-editor");
  }
  static getStubConfig() {
    return { days: 1 };
  }
  // A map with a timeline needs width more than anything, so the card spans the section and grows with its content.
  getGridOptions() {
    return { columns: "full", min_columns: 6 };
  }
  static styles = styles;
  // What the dashboard set, and what this viewer sees once their own choices on this device are applied on top.
  private dashboard?: Config;
  private config?: Config;
  private view: View = { features: {}, hidden: [] };
  private instance?: Hass;
  private filter = "";
  private layers: Layers = { satellite: false, heatmap: false, points: false };
  private menu = false;
  private configuring = false;
  private allPlaces = new Set<string>();
  private summaryOpen = false;
  private loaders = new Map<string, Distances>();
  private highlight?: Row;
  private folded = false;
  private mapHidden = false;

  private midnight?: number;
  private today = "";
  private history?: History;
  private trackers = new Map<string, Tracker>();
  private places?: Places;
  private format!: ReturnType<typeof formatters>;
  // What the rows show only changes on a draw or when an extension's data arrives, so each render reuses it.
  private rows: Row[] = [];
  private all: Row[] = [];
  private left = new Set<Row>();
  private rides = new Map<Row, Row[]>();
  private expandable = new WeakMap<Row, boolean>();
  private readonly refresh = () => {
    this.expandable = new WeakMap();
    this.requestUpdate();
  };
  private text = messages();

  set layout(value: string) {
    this.toggleAttribute("panel", value === "panel");
    this.requestUpdate();
  }

  setConfig(config: Config) {
    const count = config.days ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 30) throw Error(this.text.invalidDays);
    this.dashboard = config;
    this.view = viewed(config);
    this.config = applied(config, this.view);
    this.layers = remembered(config);
    this.filter = "";
    this.folded = config.collapsed === "timeline";
    this.mapHidden = config.collapsed === "map";
    this.summaryOpen = this.config.summary === "expanded";
    this.restart();
  }

  set hass(value: Hass) {
    const previous = this.instance;
    this.instance = value;
    if (previous?.connection !== value.connection || previous.config.time_zone !== value.config.time_zone) {
      this.localize(value);
      this.restart();
      return;
    }
    const restored = !previous.connected && value.connected;
    const units = previous.config.unit_system.length !== value.config.unit_system.length;
    const language = previous.language !== value.language;
    if (language || units || previous.locale?.time_format !== value.locale?.time_format) this.localize(value);
    if (restored) {
      this.history?.reconnect();
      void this.bound(value, this.history);
    } else if (previous.config.components !== value.config.components) this.loaded(value);
    if (language || units || previous.themes?.darkMode !== value.themes?.darkMode) this.restyle(value);
    else if (restored) this.reconnect(value);
    else if (previous.states !== value.states) this.rename(previous.states, value.states);
  }

  private localize(hass: Hass) {
    this.format = formatters(hass, this.config?.distance_unit);
    this.text = messages(hass.language);
    this.requestUpdate();
  }

  private loaded(hass: Hass) {
    const { components } = hass.config;
    if (components.includes("route_timeline")) {
      this.history?.loaded();
      if (this.earliest === undefined) void this.bound(hass, this.history);
    }
    // Loading Google Places also retires the notice that it is missing.
    if (components.includes("google_places")) {
      if (this.places?.loaded()) this.draw();
      else this.requestUpdate();
    }
  }

  private restyle(hass: Hass) {
    const map = this.renderRoot.querySelector("route-timeline-map");
    if (!this.history || !this.config || !map) return;
    void map.start(hass, this.config, this.text);
    map.toggle(this.mapLayers);
    this.draw();
  }

  private reconnect(hass: Hass) {
    const map = this.renderRoot.querySelector("route-timeline-map");
    if (this.config && map) void map.reconnect(hass, this.config, this.text);
  }

  // Redraw when a tracker's name or picture changes, not on every state update.
  private rename(previous: Hass["states"], states: Hass["states"]) {
    for (const entity of this.trackers.keys()) {
      const before = previous[entity]?.attributes;
      const after = states[entity]?.attributes;
      if (before?.friendly_name !== after?.friendly_name || before?.entity_picture !== after?.entity_picture) {
        this.draw();
        return;
      }
    }
  }

  connectedCallback() {
    super.connectedCallback();
    this.restart();
  }
  disconnectedCallback() {
    super.disconnectedCallback();
    this.open(false);
    this.configuring = false;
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
    this.loaders.clear();
    if (!this.isConnected || !this.instance || !this.config) return;
    const hass = this.instance;
    const config = this.config;
    this.highlight = undefined;
    this.format = formatters(hass, config.distance_unit);
    const timeZone = hass.config.time_zone;
    const calendar = new Intl.DateTimeFormat("sv-SE", { timeZone });
    this.today = calendar.format(new Date());
    this.midnight = window.setInterval(() => {
      const day = calendar.format(new Date());
      if (this.today === day) return;
      const follow = history.range[0] === this.today;
      this.today = day;
      if (follow) this.navigate(day, history.range.length);
      else this.draw();
    }, 60000);
    this.places = config.google_places
      ? new Places(hass, () => {
          this.requestUpdate();
        })
      : undefined;
    let initial = true;
    const history = new History(
      hass,
      config,
      this.today,
      () => {
        const fit = initial && history.hasInitialRoutes;
        if (fit) initial = false;
        this.draw(fit);
      },
      (date) => {
        this.renderRoot.querySelector("route-timeline-month")?.forget(date);
        // Every day changing means an import or new settings, which can move the start of history.
        if (date === "*") void this.bound(hass, history);
        forgetPlaces(hass);
      },
    );
    this.history = history;
    this.earliest = undefined;
    this.requestUpdate();
    void this.updateComplete.then(() => {
      if (this.history !== history || !this.instance) return;
      // A theme or unit change before the first render has no map to restart yet.
      void this.routeMap.start(this.instance, config, this.text);
      this.routeMap.toggle(this.mapLayers);
      void history.start();
      void this.bound(hass, history);
    });
  }

  private layer(config: Config, name: keyof Layers) {
    // Another view may show the same card, so start from what it saved last.
    this.layers = { ...remembered(config), [name]: !this.layers[name] };
    localStorage.setItem(storageKey(config), JSON.stringify(this.layers));
    this.routeMap.toggle(this.mapLayers);
    this.requestUpdate();
  }

  // A layer the viewer switched off as a feature stays off whatever its menu toggle last said.
  private get mapLayers(): Layers {
    return {
      satellite: this.layers.satellite,
      heatmap: this.layers.heatmap && this.config?.show_heatmap !== false,
      points: this.layers.points && this.config?.show_points !== false,
    };
  }

  // A tracker the dashboard lists stays on offer on days it has nothing to show.
  private offered(dashboard: Config, history: History) {
    return [
      ...new Map([
        ...(dashboard.entities ?? []).map((track) => [track.entity, track] as const),
        ...history.trackers,
      ]).values(),
    ];
  }

  private opener?: HTMLElement;

  private readonly configure = async ({ currentTarget }: Event) => {
    this.opener = currentTarget as HTMLElement;
    this.open(false);
    this.configuring = true;
    await this.updateComplete;
    this.renderRoot.querySelectorAll("dialog")[0].showModal();
  };

  private settings(text: Messages) {
    const { dashboard, instance, history } = this;
    if (!this.configuring || !dashboard || !instance || !history) return null;
    const settle = (view: View) => {
      const zones = this.config?.show_zones;
      this.view = view;
      remember(dashboard, view);
      this.config = applied(dashboard, view);
      if (view.hidden.includes(this.filter)) this.filter = "";
      this.loaders.clear();
      // Zones are drawn when the map starts, so only switching them restarts it.
      if (zones !== this.config.show_zones) {
        // A settings change fits the map again, unlike a theme change that also rebuilds it.
        this.routeMap.followData();
        this.restyle(instance);
      } else {
        this.routeMap.toggle(this.mapLayers);
        this.draw(true);
      }
    };
    const labels: Record<Feature, string> = {
      immich: text.immich,
      show_energy: text.energy,
      show_visits: text.visitInfo,
      show_rides: text.rides,
      show_save_zone: text.saveZone,
      summary: text.summary,
      show_zones: text.zones,
      location: text.location,
      show_heatmap: text.heatmap,
      show_points: text.points,
      show_export: text.export,
    };
    const box = (label: string, checked: boolean, change: (on: boolean) => void) =>
      html`<label
        ><input
          type="checkbox"
          .checked=${checked}
          @change=${({ target }: Event) => {
            change((target as HTMLInputElement).checked);
          }}
        />${label}</label
      >`;
    return html`<dialog
      aria-labelledby="settings"
      @close=${async () => {
        // A card leaving the page closes its open panel too, with nothing left to focus.
        if (!this.configuring) return;
        this.configuring = false;
        this.requestUpdate();
        await this.updateComplete;
        // The menu that opened the panel is gone by now, so its button takes the focus back.
        (this.opener?.isConnected
          ? this.opener
          : this.renderRoot.querySelectorAll<HTMLElement>(".options > button")[0]
        ).focus();
      }}
    >
      <h3 id="settings">${text.settingsTitle}</h3>
      ${groups.map(
        ([group, members]) =>
          html`<fieldset>
            ${group === "export" ? null : html`<legend>${text[group]}</legend>`}
            ${members
              .filter((feature) => feature !== "immich" || instance.config.components.includes("immich"))
              .map((feature) =>
                box(labels[feature], shown(dashboard, this.view, feature), (on) => {
                  // A choice that matches the dashboard is dropped, so the dashboard's later changes reach this viewer.
                  const rest = Object.fromEntries(
                    Object.entries(this.view.features).filter(([name]) => name !== feature),
                  );
                  settle({
                    ...this.view,
                    features: on === standard(dashboard, feature) ? rest : { ...rest, [feature]: on },
                  });
                }),
              )}
          </fieldset>`,
      )}
      <fieldset>
        <legend>${text.trackers}</legend>
        ${this.offered(dashboard, history).map((tracker) =>
          box(this.trackerName(tracker), !this.view.hidden.includes(tracker.entity), (on) => {
            const rest = this.view.hidden.filter((entity) => entity !== tracker.entity);
            settle({ ...this.view, hidden: on ? rest : [...rest, tracker.entity] });
          }),
        )}
      </fieldset>
      <footer>
        <button
          @click=${() => {
            settle({ features: {}, hidden: [] });
          }}
        >
          ${text.reset}
        </button>
        <button
          @click=${({ target }: Event) => {
            (target as HTMLElement).closest("dialog")?.close();
          }}
        >
          ${text.close}
        </button>
      </footer>
    </dialog>`;
  }

  // Each card listens on the window, so it reacts only to presses outside its own menu and to Escape from within itself.
  private readonly dismiss = (event: Event) => {
    const path = event.composedPath();
    const ignored =
      event instanceof KeyboardEvent
        ? event.key !== "Escape" || !path.includes(this)
        : path.includes(this.renderRoot.querySelectorAll(".options")[0]);
    if (ignored) return;
    this.open(false);
    if (event instanceof KeyboardEvent) this.renderRoot.querySelectorAll<HTMLElement>(".options > button")[0].focus();
  };

  private readonly leave = ({ relatedTarget }: FocusEvent) => {
    if (!(relatedTarget instanceof Node && this.renderRoot.querySelectorAll(".options")[0].contains(relatedTarget)))
      this.open(false);
  };

  private open(open: boolean) {
    this.menu = open;
    for (const type of ["pointerdown", "keydown"]) {
      if (open) window.addEventListener(type, this.dismiss);
      else window.removeEventListener(type, this.dismiss);
    }
    this.requestUpdate();
  }

  private options(config: Config, range: string[], text: Messages) {
    const toggle = (name: keyof Layers, label: string) =>
      html`<button
        aria-pressed=${this.layers[name]}
        @click=${() => {
          this.layer(config, name);
        }}
      >
        ${icon(mdiCheck)}${label}
      </button>`;
    const layers = (
      [
        ["satellite", text.satellite, config.satellite_tile_url],
        ["heatmap", text.heatmap, config.show_heatmap],
        ["points", text.points, config.show_points],
      ] as const
    ).filter(([, , offered]) => offered);
    return html`<div class="options" @focusout=${this.leave}>
      <button
        aria-label=${text.options}
        title=${text.options}
        aria-expanded=${this.menu}
        aria-controls="options"
        @click=${() => {
          this.open(!this.menu);
        }}
      >
        ${icon(mdiDotsVertical)}
      </button>
      ${
        this.menu
          ? html`<div id="options" tabindex="-1">
              ${
                layers.length
                  ? html`<div role="group" aria-labelledby="layers">
                      <h4 id="layers">${text.layers}</h4>
                      ${layers.map(([name, label]) => toggle(name, label))}
                    </div>`
                  : null
              }
              ${config.show_export ? this.exports(range, text) : null}
              <div>
                <button aria-haspopup="dialog" @click=${this.configure}>${icon(mdiCog)}${text.settings}</button>
              </div>
            </div>`
          : null
      }
    </div>`;
  }

  // A selected trip exports alone; otherwise the export holds what the timeline shows.
  private exports(range: string[], text: Messages) {
    const trip = this.highlight && "path" in this.highlight.segment ? this.highlight : undefined;
    const rows = trip ? [trip] : range.flatMap((day) => this.shown(day));
    if (!exportable(rows)) return null;
    const stamp = new Intl.DateTimeFormat("sv-SE", {
      timeZone: this.instance?.config.time_zone,
      dateStyle: "short",
      timeStyle: "short",
    });
    const [first, ...rest] = [...range].sort();
    const file =
      "route-timeline-" +
      (trip
        ? stamp
            .format(trip.segment.start * 1000)
            .replace(" ", "-")
            .replace(":", "")
        : [first, ...rest.slice(-1)].join("_"));
    const heading = trip
      ? text.exportTrip
      : range.length === 1
        ? text.exportDay
        : text.exportDays.replace("{count}", String(range.length));
    return html`<div role="group" aria-labelledby="export">
      <h4 id="export">${heading}</h4>
      ${(["gpx", "geojson"] as const).map(
        (format) =>
          html`<button
            @click=${() => {
              this.open(false);
              void download(
                rows,
                { tracker: (row) => this.trackerName(row), title: (segment) => this.segmentName(segment) },
                format,
                file,
              );
            }}
          >
            ${icon(mdiDownload)}${format === "gpx" ? "GPX" : "GeoJSON"}
          </button>`,
      )}
    </div>`;
  }

  // The first day with history: null before there is any, undefined while the integration cannot say.
  private earliest?: string | null;
  private asked = 0;

  private get first(): Bounds {
    return this.earliest === null ? this.today : this.earliest;
  }

  private async bound(hass: Hass, history: History | undefined) {
    const request = ++this.asked;
    let earliest: string | null;
    try {
      ({ earliest } = await hass.callWS<{ earliest: string | null }>({ type: "route_timeline/bounds" }));
    } catch (error) {
      // An older backend has no bounds and the calendar reaches back as far as dates go; a lost connection or an
      // integration still loading is asked again once it comes back.
      if (typeof error !== "object" || error === null || !("code" in error)) throw error;
      return;
    }
    // An import can finish while an earlier answer is on its way, so only the latest answer counts.
    if (this.history !== history || request !== this.asked) return;
    this.earliest = earliest;
    this.requestUpdate();
  }

  private touched?: { x: number; y: number };

  // A touch near either screen edge belongs to the system's back gesture, and a second finger means a pinch.
  private readonly touch = {
    passive: true,
    handleEvent: ({ touches }: TouchEvent) => {
      const [{ clientX: x, clientY: y }] = touches;
      const edge = x < 24 || x > window.innerWidth - 24;
      this.touched = touches.length === 1 && !edge ? { x, y } : undefined;
    },
  };

  // A clearly sideways swipe over a single day's timeline moves a day, the way the arrows do; scrolling stays vertical.
  private readonly swipe = {
    passive: true,
    handleEvent: (event: TouchEvent) => {
      this.swiped(event);
    },
  };

  private swiped({ type, changedTouches: [{ clientX, clientY }] }: TouchEvent) {
    const { touched, history } = this;
    this.touched = undefined;
    if (type === "touchcancel" || !touched || !history || history.range.length > 1) return;
    const x = clientX - touched.x;
    if (Math.abs(x) < 60 || Math.abs(x) < 2 * Math.abs(clientY - touched.y)) return;
    // In a right-to-left layout the next day lies to the left, so the same swipe goes the other way.
    const forward = x < 0 !== (document.documentElement.dir === "rtl");
    const [day] = history.range;
    const target = shift(day, forward ? 1 : -1);
    if (target >= (this.first ?? firstDay) && target <= this.today) this.navigate(target, 1);
  }

  // The calendar marks each day with the farthest a shown tracker went: a person and their car share one drive.
  private distances(hass: Hass) {
    const filter = this.filter;
    const known = this.loaders.get(filter);
    if (known) return known;
    const loader: Distances = async (start, end) => {
      let days: Record<string, Record<string, { distance_m: number }>>;
      try {
        days = await hass.callWS({ type: "route_timeline/summary", start, end });
      } catch (error) {
        if (typeof error !== "object" || error === null || !("code" in error)) throw error;
        // The marks only help pick a day: an older backend leaves the calendar plain, a failure leaves it for later.
        return error.code === "unknown_command" ? {} : undefined;
      }
      const shown = (entity: string) => (filter ? entity === filter : this.trackers.has(entity));
      return Object.fromEntries(
        Object.entries(days).map(([day, trackers]) => [
          day,
          Math.max(
            0,
            ...Object.entries(trackers).flatMap(([entity, { distance_m }]) => (shown(entity) ? [distance_m] : [])),
          ),
        ]),
      );
    };
    this.loaders.set(filter, loader);
    return loader;
  }

  private get routeMap() {
    return this.renderRoot.querySelectorAll<RouteMap>("route-timeline-map")[0];
  }

  private readonly navigate = (date: string, count: number) => {
    this.highlight = undefined;
    this.routeMap.followData();
    this.allPlaces.clear();
    this.history?.navigate(date, count);
  };

  private draw(force = false) {
    if (!this.history || !this.instance) return;
    const hidden = new Set(this.view.hidden);
    this.trackers = new Map([...this.history.trackers].filter(([entity]) => !hidden.has(entity)));
    const known = knownTracks();
    const seen = [...this.history.trackers.keys()].filter((entity) => !known.includes(entity));
    if (seen.length) localStorage.setItem(tracksKey, JSON.stringify([...known, ...seen]));
    // A picked tracker stays picked across dates; only days that have all arrived without it let it go.
    const arrived = this.history.range.every((date) => this.history?.groups.has(date));
    if (this.filter && arrived && !this.trackers.has(this.filter)) this.filter = "";
    const { range } = this.history;
    this.rows = range.flatMap((date) => this.visible(date));
    // Photos keep the row they belong to whoever the viewer hides, so ownership looks at every tracker.
    const order = [...this.history.trackers.keys()];
    const all = range.flatMap((date) => this.history?.groups.get(date)?.rows ?? []);
    this.all = order.flatMap((entity) => all.filter((row) => row.entity === entity));
    this.left = new Set(range.flatMap((date) => [...shared(this.visible(date)).hidden]));
    // A rider's trip names the car's drive even while a tracker filter hides the car.
    this.rides = new Map(range.flatMap((date) => [...shared(this.listed(date)).rides]));
    this.expandable = new WeakMap();
    const rows = range.flatMap((date) => this.shown(date));
    this.highlight = rows.find(
      (row) => row.entity === this.highlight?.entity && row.segment.start === this.highlight.segment.start,
    );
    const markers: LocationMarker[] = [];
    const today = this.history.groups.get(this.today);
    if (!this.config?.hide_current_location && !this.highlight && today) {
      for (const tracker of today.trackers) {
        const { entity, color } = tracker;
        if ((this.filter && this.filter !== entity) || !this.trackers.has(entity)) continue;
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

  private hidesAll(dashboard: Config, history: History) {
    const offered = this.offered(dashboard, history);
    return offered.length > 0 && offered.every(({ entity }) => this.view.hidden.includes(entity));
  }

  private trackerName({ entity, name }: Pick<Tracker, "entity" | "name">) {
    return name ?? this.instance?.states[entity]?.attributes.friendly_name ?? entity;
  }

  // A tracker the viewer hid is gone from everything the card shows; the backend still links its trips.
  private listed(date: string) {
    return (this.history?.groups.get(date)?.rows ?? []).filter((row) => this.trackers.has(row.entity));
  }

  private visible(date: string) {
    return this.listed(date).filter((row) => !this.filter || row.entity === this.filter);
  }

  // The list and the map leave out a car's drive that a rider's trip shown with it already stands for.
  private shown(date: string) {
    return this.visible(date).filter((row) => !this.left.has(row));
  }
  protected render() {
    const text = this.text;
    if (!this.history || !this.dashboard || !this.config || !this.instance)
      return html`<article>${text.waiting}</article>`;
    const error = this.history.error(text, (day) => this.format.day.format(new Date(day)), this.instance.language);
    const days = [...this.history.range];
    if (!this.config.reverse_timeline_order) days.reverse();
    const config = this.config;
    const context: RowContext = {
      hass: this.instance,
      config,
      text,
      format: this.format,
      rows: this.rows,
      all: this.all,
      ride: (row) => this.rides.get(row) ?? [],
      show: (row) => {
        this.filter = row.entity;
        void this.select(row);
      },
      refresh: this.refresh,
      placeName: (visit) => this.placeName(visit),
    };
    const dimensions = {
      "--height": config.map_height_px ? String(config.map_height_px) + "px" : undefined,
      "--width": config.timeline_width ? String(config.timeline_width) + "px" : undefined,
    };
    return html`<article
      ?ampm=${this.format.clock.resolvedOptions().hour12}
      ?grouped=${config.group_by_tracker}
      ?dark=${this.instance.themes?.darkMode}
      class=${config.layout ?? "auto"}
      ?folded=${this.folded}
      ?map-hidden=${this.mapHidden}
      style=${styleMap(dimensions)}
    >
      <aside>
        <header>
          <h2>${icon(mdiMapMarkerPath)}${config.title ?? text.title}</h2>
          <div class="tools">
            ${this.options(config, this.history.range, text)}
            <button
              aria-label=${text.map}
              title=${text.map}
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
              title=${text.title}
              aria-expanded=${!this.folded}
              @click=${async () => {
                this.folded = !this.folded;
                this.mapHidden = false;
                this.requestUpdate();
                await this.updateComplete;
                this.routeMap.relayout();
              }}
            >
              ${icon(this.folded ? mdiChevronDown : mdiChevronUp)}
            </button>
          </div>
          ${dateControls(
            this.history.range,
            this.today,
            this.format,
            text,
            this.navigate,
            this.distances(this.instance),
            this.first,
          )}
        </header>
        <nav>
          ${this.chip("", text.all)}
          ${[...this.trackers.values()].map((row) => this.chip(row.entity, this.trackerName(row), row.color))}
        </nav>
        <section @touchstart=${this.touch} @touchend=${this.swipe} @touchcancel=${this.swipe}>
          ${
            error
              ? html`<p role="alert" class="failed">
                  <span>${error}</span>
                  <button
                    @click=${() => {
                      this.history?.retry();
                    }}
                  >
                    ${text.retry}
                  </button>
                </p>`
              : null
          }
          ${
            config.google_places && !this.instance.config.components.includes("google_places")
              ? html`<p class="notice">${text.placesNotice}</p>`
              : null
          }
          ${
            this.hidesAll(this.dashboard, this.history)
              ? html`<p class="notice">
                  <span>${text.allHidden}</span
                  ><button aria-haspopup="dialog" @click=${this.configure}>${text.settings}</button>
                </p>`
              : html`${this.summary(context)}
                ${repeat(
                  days,
                  (day) => day,
                  (day) => this.day(day, context),
                )}`
          }
          ${this.history.loading ? html`<p role="status">${text.loading}</p>` : null}
        </section>
      </aside>
      <route-timeline-map
        .insets=${this.insets}
        .cooperative=${!this.hasAttribute("panel")}
        @select=${(event: CustomEvent<Row>) => {
          this.folded = false;
          void this.select(event.detail);
        }}
      ></route-timeline-map>
      <button
        class="fit"
        aria-label=${text.fit}
        title=${text.fit}
        @click=${() => {
          this.highlight = undefined;
          this.draw(true);
        }}
      >
        ${icon(mdiCrosshairsGps)}
      </button>
      ${this.settings(text)}
    </article>`;
  }

  private readonly insets = () => {
    const panel = this.renderRoot.querySelectorAll("aside")[0].getBoundingClientRect();
    const map = this.routeMap.getBoundingClientRect();
    // At fractional device pixel ratios a panel stacked below the map can start a fraction of a pixel above its bottom.
    const inset = this.config?.layout !== "horizontal" && panel.top < map.bottom - 1 ? panel.width + 16 : 0;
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

  // One day needs no header: the summary row above carries its distances.
  private day(day: string, context: RowContext) {
    if (!this.history?.groups.has(day)) return null;
    const rows = this.visible(day);
    const listed = this.shown(day);
    const visible = this.config?.hide_moving ? listed.filter(({ segment }) => "center" in segment) : listed;
    const groups = Map.groupBy(visible, (row) => (this.config?.group_by_tracker ? row.entity : ""));
    const body = visible.length
      ? [...groups].map(
          ([entity, items]) =>
            html`<div>
              ${
                entity
                  ? this.groupHeading(
                      items[0],
                      rows.filter((row) => row.entity === entity),
                    )
                  : null
              }
              ${items.map((row) => this.row(row, context))}
            </div>`,
        )
      : html`<p>${this.text.empty}</p>`;
    if (this.history.range.length === 1) return body;
    // The note sits below the day's header, since a link inside a disclosure's summary reads as part of its name.
    const stale = this.stale(rows);
    return html`<details open>
      <summary>
        <time datetime=${day}>${this.format.day.format(new Date(day))}</time
        ><span class="count" title=${this.text.stops}
          >${icon(mdiMapMarker)}<span class="spoken">${this.text.stops} </span>${
            listed.filter(({ segment }) => "center" in segment).length
          }</span
        >${this.travelled(rows)}${icon(mdiChevronDown)}
      </summary>
      ${stale ? html`<p class="figures">${stale}</p>` : null} ${body}
    </details>`;
  }

  // A person and the car they ride in record the same drive, so each tracker's distance stays on its own; a narrow card
  // has room for the farthest alone.
  private travelled(rows: Row[]) {
    const trackers = [...Map.groupBy(rows, ({ entity }) => entity).values()].flatMap((items) => {
      const meters = distance(items);
      return meters ? [{ row: items[0], meters }] : [];
    });
    return html`<span class="distances"
      >${
        this.config?.group_by_tracker
          ? null
          : trackers.length > 1
            ? html`${trackers.map(
                  ({ row, meters }) =>
                    html`<span
                      class="tracker"
                      style=${styleMap({ "--track": row.color })}
                      title=${this.trackerName(row)}
                      ><span>${this.format.distance(meters)}</span></span
                    >`,
                )}<span class="largest"
                  >${this.format.distance(Math.max(...trackers.map(({ meters }) => meters)))}</span
                >`
            : trackers.map(({ meters }) => html`<span>${this.format.distance(meters)}</span>`)
      }</span
    >`;
  }

  // A day archived under older settings says so once, and an administrator can open the integration to change them.
  private stale(rows: Row[]) {
    if (!rows.some(({ segment }) => segment.archived === "stale")) return null;
    const { staleArchive } = this.text;
    return html`<span class="stale"
      >${icon(mdiHistory)}${
        this.instance?.user?.is_admin ? html`<a href=${integration} @click=${follow}>${staleArchive}</a>` : staleArchive
      }</span
    >`;
  }

  private placeName(visit: Visit) {
    return visit.zone ?? this.places?.name(visit.center) ?? visit.place ?? undefined;
  }

  private groupHeading(tracker: Tracker, rows: Row[]) {
    const total = distance(rows);
    return html`<h3 style=${styleMap({ "--track": tracker.color })}>
      ${this.trackerName(tracker)}<small>${total ? this.format.distance(total) : null}</small>
    </h3>`;
  }

  // On one day the summary row also carries the day's distances and its archive note.
  private summary(context: RowContext) {
    if (!context.rows.length) return null;
    const { text } = context;
    const single = this.history?.range.length === 1;
    const figures = single ? this.travelled(context.rows) : null;
    const stale = single ? this.stale(context.rows) : null;
    // A hidden summary still leaves a line for what one day would otherwise lose with its header.
    const moved = !this.config?.group_by_tracker && distance(context.rows) > 0;
    if (this.config?.summary === "hidden")
      return single && (moved || stale)
        ? html`<div class="summary"><p class="figures">${figures}${stale}</p></div>`
        : null;
    return html`<div class="summary">
      <button
        aria-expanded=${this.summaryOpen}
        @click=${() => {
          this.summaryOpen = !this.summaryOpen;
          this.requestUpdate();
        }}
      >
        ${icon(mdiChartBar)}<span>${text.summary}</span>${figures}${icon(this.summaryOpen ? mdiChevronUp : mdiChevronDown)}
      </button>
      ${stale ? html`<p class="figures">${stale}</p>` : null} ${this.summaryOpen ? this.totals(context) : null}
    </div>`;
  }

  private totals(context: RowContext) {
    const { text, format } = context;
    const home = this.instance?.states["zone.home"]?.attributes.friendly_name;
    const groups = Map.groupBy(context.rows, ({ entity }) => entity);
    return html`${[...groups.values()].map((rows) => {
      const { distance, trips, stops, home: atHome, away, missing, activities, places: all } = totals(rows, home);
      // Home already has its own figure, and an unnamed stop says nothing on its own.
      const places = all.flatMap((place) => {
        const name = this.placeName(place.visit);
        return name && place.visit.zone !== home ? [{ ...place, name }] : [];
      });
      const shown = this.allPlaces.has(rows[0].entity) ? places : places.slice(0, 3);
      const figures = [
        [text.distance, format.distance(distance)],
        [text.trips, String(trips)],
        [text.stops, String(stops)],
        ...(home === undefined
          ? []
          : [
              [text.atHome, format.duration(atHome)],
              [text.away, format.duration(away)],
            ]),
        ...(missing >= 60 ? [[text.noData, format.duration(missing)]] : []),
      ];
      return html`<div class="totals" style=${styleMap({ "--track": rows[0].color })}>
        ${groups.size > 1 ? html`<h4>${this.trackerName(rows[0])}</h4>` : null}
        <dl>
          ${figures.map(
            ([label, value]) =>
              html`<div>
                <dt>${label}</dt>
                <dd>${value}</dd>
              </div>`,
          )}
        </dl>
        ${
          activities.length > 1
            ? html`<p class="bar" aria-hidden="true">
                  ${activities.map(
                    (activity, index) =>
                      html`<span
                        style=${styleMap({ flex: String(activity.distance), "--share": shade(index) })}
                      ></span>`,
                  )}
                </p>
                <ul class="activities">
                  ${activities.map(
                    (activity, index) =>
                      html`<li style=${styleMap({ "--share": shade(index) })}>
                        ${icon(activityIcon(activity.name ?? ""))}<span
                          >${activity.name ? modeName(activity.name, text) : text.trip}</span
                        >
                        <span>${format.distance(activity.distance)} · ${format.duration(activity.time)}</span>
                      </li>`,
                  )}
                </ul>`
            : null
        }
        ${
          places.length
            ? html`<ol class="places">
                ${shown.map(
                  ({ visit, name, visits, total, last }) =>
                    html`<li>
                      <button
                        @click=${() => {
                          // The place's latest stay begins at its last arrival, even when midnight splits it into rows.
                          // A car's stop after a shared drive is left out of the list, so the rider's stop then stands in.
                          const listed = this.rows.filter((row) => !this.left.has(row));
                          void this.select(
                            listed.find(
                              ({ entity, segment }) =>
                                entity === rows[0].entity &&
                                "center" in segment &&
                                segment.start === last &&
                                samePlace(segment, visit),
                            ) ??
                              listed.find(
                                ({ segment }) => "center" in segment && segment.start <= last && last < segment.end,
                              ),
                          );
                        }}
                      >
                        <strong>${name}</strong>
                        <small
                          >${
                            visits > 1
                              ? text.placeStats
                                  .replace("{count}", String(visits))
                                  .replace("{total}", format.duration(total))
                                  .replace("{average}", format.duration(total / visits))
                              : format.duration(total)
                          }
                          · ${text.lastVisit.replace("{date}", format.when(last))}</small
                        >
                      </button>
                    </li>`,
                )}
              </ol>`
            : null
        }
        ${
          shown.length < places.length
            ? html`<button
                class="more"
                @click=${() => {
                  this.allPlaces.add(rows[0].entity);
                  this.requestUpdate();
                }}
              >
                ${text.showAll.replace("{count}", String(places.length))}
              </button>`
            : null
        }
      </div>`;
    })}`;
  }

  private segmentName(segment: Segment) {
    if ("center" in segment) return this.placeName(segment) ?? this.text.stop;
    const activity = mode(segment);
    return activity ? modeName(activity, this.text) : this.text.trip;
  }

  private row(row: Row, context: RowContext) {
    const { segment, color } = row;
    const stay = "center" in segment;
    const title = this.segmentName(segment);
    const activity = stay ? null : mode(segment);
    const custom = stay ? undefined : modeIcon(this.config?.activity_icon_map, activity ?? this.text.trip);
    const vehicle = stay ? undefined : segment.vehicle;
    const car = vehicle && (this.trackers.get(vehicle) ?? { entity: vehicle });
    // With one tracker shown, its name under every row says nothing; the car it rode in still does.
    const alone = this.filter !== "" || this.trackers.size === 1;
    const who = [alone ? "" : this.trackerName(row), car ? this.trackerName(car) : ""].filter(Boolean).join(" · ");
    const marks = badges(row, context);
    const selected = this.highlight === row;
    let expandable = this.expandable.get(row);
    if (expandable === undefined) {
      expandable = details(row, context).length > 0 || actions(row, context).length > 0;
      this.expandable.set(row, expandable);
    }
    const id = "details-" + row.entity + "-" + String(segment.start);
    return html`<button
        class="row"
        aria-pressed=${selected}
        aria-expanded=${expandable ? selected : nothing}
        aria-controls=${expandable ? id : nothing}
        style=${styleMap({ "--track": this.config?.timeline_use_entity_color === false ? undefined : color })}
        @click=${() => {
          void this.select(this.highlight === row ? undefined : row);
        }}
      >
        <time
          >${this.format.clock.format(segment.start * 1000)}<small
            >${this.format.clock.format(segment.end * 1000)}</small
          ></time
        >
        <i class=${stay ? "stay" : "trip"}
          >${
            custom
              ? html`<ha-icon .icon=${custom}></ha-icon>`
              : icon(stay ? mdiMapMarker : activityIcon(activity ?? ""))
          }</i
        >
        <span
          ><strong>${title}</strong
          >${!who || (this.config?.group_by_tracker && !vehicle) ? null : html`<small>${who}</small>`}</span
        >
        <span class="stats"
          >${this.format.duration(segment.end - segment.start)}
          ${stay ? null : html`<small>${this.format.distance(segment.distance_m)}</small>`}
          ${marks.length ? html`<span class="badges">${marks}</span>` : null}
        </span>
      </button>
      ${selected ? this.details(row, context, id) : null}`;
  }

  private details(row: Row, context: RowContext, id: string) {
    const lines = details(row, context);
    const buttons = actions(row, context);
    if (!lines.length && !buttons.length) return null;
    return html`<div
      class="details"
      id=${id}
      style=${styleMap({ "--track": this.config?.timeline_use_entity_color === false ? undefined : row.color })}
    >
      ${lines}${buttons.length ? html`<div class="actions">${buttons}</div>` : null}
    </div>`;
  }

  // The details open below the row and can reach past the bottom of the list, wherever the selection came from; the
  // row itself scrolls in last, so a tall details block never pushes it out of view.
  private async select(row: Row | undefined) {
    this.highlight = row;
    this.draw(true);
    if (!row) return;
    await this.updateComplete;
    // Another selection or a new date can come first.
    if (this.highlight !== row) return;
    const selected = this.renderRoot.querySelectorAll('.row[aria-pressed="true"]')[0];
    const day = selected.closest("details");
    if (day) day.open = true;
    const next = selected.nextElementSibling;
    if (next?.matches(".details")) next.scrollIntoView({ block: "nearest" });
    selected.scrollIntoView({ block: "nearest" });
  }
}

function distance(rows: Row[]) {
  return rows.reduce((sum, { segment }) => sum + ("distance_m" in segment ? segment.distance_m : 0), 0);
}

// The largest share takes the tracker's color and each smaller one a lighter tint of it.
function shade(index: number) {
  return "color-mix(in srgb, var(--track) " + String(Math.max(100 - index * 22, 25)) + "%, var(--paper))";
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

interface CustomCard {
  type: string;
  name: string;
  description: string;
  preview: boolean;
  documentationURL: string;
  getEntitySuggestion: (hass: Hass, entity: string) => { config: Config & { type: string } } | null;
}
const dashboard = window as Window & { customCards?: CustomCard[] };
dashboard.customCards ??= [];
dashboard.customCards.push({
  type: "route-timeline-card",
  name: "Route Timeline",
  get description() {
    return messages().title;
  },
  preview: true,
  documentationURL: "https://ha-route-timeline.readthedocs.io/en/latest/setup.html",
  // Only for the trackers the integration records; before a card has shown them, people and GPS trackers are likely.
  getEntitySuggestion(hass, entity) {
    if (!hass.config.components.includes("route_timeline")) return null;
    const known = knownTracks();
    const tracked = known.length
      ? known.includes(entity)
      : entity.startsWith("person.") || hass.states[entity]?.attributes.source_type === "gps";
    return tracked ? { config: { type: "custom:route-timeline-card", entities: [{ entity }] } } : null;
  },
});

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-card": RouteTimeline;
  }
}
