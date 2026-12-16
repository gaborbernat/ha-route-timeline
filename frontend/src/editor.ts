import { html, LitElement } from "lit";
import { guard } from "lit/directives/guard.js";

import type { Hass } from "./history";
import { type Messages, messages } from "./locale";

export interface Config {
  title?: string;
  collapsed?: "none" | "timeline" | "map";
  summary?: "collapsed" | "expanded" | "hidden";
  timeline_use_entity_color?: boolean;
  layout?: "auto" | "vertical" | "horizontal";
  map_height_px?: number;
  timeline_width?: number;
  theme_mode?: "auto" | "light" | "dark";
  scale_ruler?: boolean;
  default_zoom?: number;
  auto_fit?: boolean;
  fit_zones?: boolean;
  hide_moving?: boolean;
  hide_current_location?: boolean;
  group_by_tracker?: boolean;
  default_fit?: "path" | "current_location";
  hide_unselected_on_map?: boolean;
  show_direction?: boolean;
  line_width?: number;
  activity_icon_map?: Record<string, string>;
  distance_unit?: "auto" | "metric" | "imperial";
  days?: number;
  reverse_timeline_order?: boolean;
  show_zones?: boolean;
  show_energy?: boolean;
  show_visits?: boolean;
  show_rides?: boolean;
  show_save_zone?: boolean;
  show_heatmap?: boolean;
  show_points?: boolean;
  show_export?: boolean;
  google_places?: boolean;
  immich?: boolean;
  immich_url?: string;
  satellite_tile_url?: string;
  satellite_attribution?: string;
  entities?: { entity: string; name?: string; color?: string }[];
}

function fields(text: Messages, hass?: Hass) {
  const label = (key: string, fallback: string) => {
    const translated = hass?.localize?.("ui." + key);
    if (!translated) return fallback;
    return translated;
  };
  const card = (key: string, fallback: string) => label("panel.lovelace.editor.card." + key, fallback);
  const map = (key: string, fallback: string) => card("map." + key, fallback);
  const auto = { value: "auto", label: label("common.auto", "Auto") };
  const number = (name: string, label: string, min: number, max: number) => ({
    name,
    label,
    selector: { number: { min, max, unit_of_measurement: "px", mode: "box" } },
  });
  const group = (title: string, icon: string, schema: unknown[]) => ({
    type: "expandable",
    name: "",
    flatten: true,
    title,
    label: title,
    icon: "mdi:" + icon,
    schema,
  });
  const groupBy = hass?.localize?.("ui.components.subpage-data-table.group_by", { groupColumn: text.tracker });
  return [
    {
      name: "entities",
      label: text.entities,
      selector: {
        object: {
          multiple: true,
          label_field: "entity",
          fields: {
            entity: {
              required: true,
              label: text.tracker,
              selector: { entity: { domain: ["person", "device_tracker"] } },
            },
            name: { label: text.label, selector: { text: {} } },
            color: { label: text.color, selector: { text: {} } },
          },
        },
      },
    },
    { name: "days", label: text.days, selector: { number: { min: 1, max: 30, mode: "box" } } },
    { name: "reverse_timeline_order", label: text.newest, selector: { boolean: {} } },
    group(map("appearance", "Appearance"), "palette-outline", [
      { name: "title", label: card("generic.title", "Title"), selector: { text: {} } },
      {
        name: "layout",
        label: label("panel.lovelace.editor.edit_card.tab_layout", "Layout"),
        selector: {
          select: {
            mode: "dropdown",
            options: [
              auto,
              ...["vertical", "horizontal"].map((value) => ({
                value,
                label: card("tile.content_layout_options." + value, value[0].toUpperCase() + value.slice(1)),
              })),
            ],
          },
        },
      },
      number("map_height_px", text.map + " · " + text.height, 180, 1400),
      number("timeline_width", text.title + " · " + text.width, 280, 600),
      {
        name: "distance_unit",
        label: card("generic.unit", "Unit"),
        selector: {
          select: {
            mode: "dropdown",
            options: [auto, { value: "metric", label: "km" }, { value: "imperial", label: "mi" }],
          },
        },
      },
      {
        name: "collapsed",
        label: label("common.collapse", "Collapse"),
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "none", label: label("common.none", "None") },
              { value: "timeline", label: text.title },
              { value: "map", label: text.map },
            ],
          },
        },
      },
      { name: "group_by_tracker", label: groupBy ?? "Group by tracker", selector: { boolean: {} } },
      { name: "hide_moving", label: label("common.hide", "Hide") + " · " + text.trip, selector: { boolean: {} } },
    ]),
    // Each viewer can switch these parts again for themselves from the card's menu, in the same groups.
    group(text.list, "format-list-bulleted", [
      {
        name: "summary",
        label: text.summary,
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "collapsed", label: label("common.collapse", "Collapse") },
              { value: "expanded", label: label("common.expand", "Expand") },
              { value: "hidden", label: label("common.hide", "Hide") },
            ],
          },
        },
      },
      ...(
        [
          ["show_visits", text.visitInfo],
          ["show_rides", text.rides],
          ["show_energy", text.energy],
          ...(hass?.config.components.includes("immich") ? [["immich", text.immich] as const] : []),
          ["show_save_zone", text.saveZone],
        ] as const
      ).map(([name, label]) => ({ name, label, selector: { boolean: {} } })),
    ]),
    group(text.map, "map-outline", [
      {
        name: "theme_mode",
        label: map("theme_mode", "Theme mode"),
        selector: {
          select: {
            mode: "dropdown",
            options: [
              auto,
              ...["light", "dark"].map((value) => ({
                value,
                label: map("theme_modes." + value, value[0].toUpperCase() + value.slice(1)),
              })),
            ],
          },
        },
      },
      {
        name: "default_zoom",
        label: map("default_zoom", "Default zoom"),
        selector: { number: { min: 1, max: 20, mode: "box" } },
      },
      number("line_width", text.trip + " · " + text.width, 2, 14),
      { name: "show_direction", label: text.direction, selector: { boolean: {} } },
      { name: "scale_ruler", label: map("scale_ruler", "Scale ruler"), selector: { boolean: {} } },
      { name: "auto_fit", label: map("auto_fit", "Auto fit"), selector: { boolean: {} } },
      { name: "fit_zones", label: map("fit_zones", "Fit zones"), selector: { boolean: {} } },
      { name: "show_zones", label: text.zones, selector: { boolean: {} } },
      {
        name: "hide_current_location",
        label: label("common.hide", "Hide") + " · " + label("components.map.location", "Location"),
        selector: { boolean: {} },
      },
      { name: "show_heatmap", label: text.heatmap, selector: { boolean: {} } },
      { name: "show_points", label: text.points, selector: { boolean: {} } },
    ]),
    { name: "show_export", label: text.export, selector: { boolean: {} } },
    group(text.satellite, "layers-outline", [
      { name: "satellite_tile_url", label: text.tiles, selector: { text: {} } },
      { name: "satellite_attribution", label: text.attribution, selector: { text: {} } },
    ]),
    { name: "google_places", label: text.places, selector: { boolean: {} } },
    ...(hass?.config.components.includes("immich")
      ? [
          group(text.immich, "image-multiple-outline", [
            { name: "immich_url", label: text.immichUrl, selector: { text: { type: "url" } } },
          ]),
        ]
      : []),
  ];
}

const shownByDefault = Object.fromEntries(
  [
    "auto_fit",
    "show_direction",
    "immich",
    "show_energy",
    "show_visits",
    "show_rides",
    "show_save_zone",
    "show_heatmap",
    "show_points",
    "show_export",
  ].map((name) => [name, true]),
);

class TimelineEditor extends LitElement {
  static properties = { hass: { attribute: false } };
  declare hass?: Hass;
  private config: Config = {};

  setConfig(config: Config) {
    this.config = config;
    this.requestUpdate();
  }

  protected render() {
    const text = messages(this.hass?.language);
    return html`<ha-form
      .hass=${this.hass}
      .data=${{ ...shownByDefault, ...this.config }}
      .schema=${guard([text, this.hass?.localize, this.hass?.config.components], () => fields(text, this.hass))}
      .computeLabel=${(field: { label: string }) => field.label}
      @value-changed=${(event: CustomEvent<{ value: Config }>) => {
        this.dispatchEvent(
          new CustomEvent("config-changed", {
            bubbles: true,
            composed: true,
            detail: { config: { ...this.config, ...event.detail.value } },
          }),
        );
      }}
    ></ha-form>`;
  }
}
customElements.define("route-timeline-editor", TimelineEditor);

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-editor": TimelineEditor;
  }
}
