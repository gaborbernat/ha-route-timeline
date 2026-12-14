import { html, LitElement } from "lit";
import { guard } from "lit/directives/guard.js";

import type { Hass } from "./history";
import { type Messages, messages } from "./locale";

export interface Config {
  days?: number;
  reverse_timeline_order?: boolean;
  show_zones?: boolean;
  google_places?: boolean;
  satellite_tile_url?: string;
  satellite_attribution?: string;
  entities?: { entity: string; name?: string; color?: string }[];
}

function fields(text: Messages) {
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
    { name: "show_zones", label: text.zones, selector: { boolean: {} } },
    { name: "google_places", label: text.places, selector: { boolean: {} } },
    { name: "satellite_tile_url", label: text.tiles, selector: { text: {} } },
    { name: "satellite_attribution", label: text.attribution, selector: { text: {} } },
  ];
}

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
      .data=${this.config}
      .schema=${guard([text], () => fields(text))}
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
