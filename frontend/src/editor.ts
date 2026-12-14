import { html, LitElement } from "lit";

import type { Hass } from "./history";

export interface Config {
  days?: number;
  reverse_timeline_order?: boolean;
  show_zones?: boolean;
  google_places?: boolean;
  satellite_tile_url?: string;
  satellite_attribution?: string;
  entities?: { entity: string; name?: string; color?: string }[];
}

const fields = [
  {
    name: "entities",
    label: "Tracks (empty shows all)",
    selector: {
      object: {
        multiple: true,
        label_field: "entity",
        fields: {
          entity: { required: true, label: "Tracker", selector: { entity: { domain: ["person", "device_tracker"] } } },
          name: { label: "Label", selector: { text: {} } },
          color: { label: "Color", selector: { text: {} } },
        },
      },
    },
  },
  { name: "days", label: "Calendar days", selector: { number: { min: 1, max: 30, mode: "box" } } },
  { name: "reverse_timeline_order", label: "Newest first", selector: { boolean: {} } },
  { name: "show_zones", label: "Show zones on map", selector: { boolean: {} } },
  { name: "google_places", label: "Send unzoned stops to Google Places", selector: { boolean: {} } },
  { name: "satellite_tile_url", label: "Satellite tile URL", selector: { text: {} } },
  { name: "satellite_attribution", label: "Satellite attribution", selector: { text: {} } },
];

class TimelineEditor extends LitElement {
  static properties = { hass: { attribute: false } };
  declare hass: Hass;
  private config: Config = {};

  setConfig(config: Config) {
    this.config = config;
    this.requestUpdate();
  }

  protected render() {
    return html`<ha-form
      .hass=${this.hass}
      .data=${this.config}
      .schema=${fields}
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
