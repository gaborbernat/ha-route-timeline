import { html, LitElement, nothing } from "lit";

import { extend } from "./extensions";
import type { Hass, Position, Visit } from "./history";
import type { Messages } from "./locale";
import { meters } from "./visits";

interface Place {
  center: Position;
  radius: number;
  name: string | null;
  visits: number;
  trackers: string[];
}

interface Answer {
  places: Place[];
  complete: boolean;
}

// Home Assistant's own default for a new zone, used when the stop is not part of a frequent place.
const defaultRadius = 100;
// A place spread wider than this is a neighbourhood, not somewhere to arrive.
const largestRadius = 1000;
// Only a complete answer is kept: the first one arrives while the server still reads older days.
const known = new WeakMap<Hass["connection"], Place[]>();

export function forgetPlaces(hass: Hass) {
  known.delete(hass.connection);
}

async function frequent(hass: Hass) {
  const kept = known.get(hass.connection);
  if (kept) return kept;
  try {
    const answer = await hass.callWS<Answer>({ type: "route_timeline/places" });
    if (answer.complete) known.set(hass.connection, answer.places);
    return answer.places;
  } catch {
    return [];
  }
}

interface Draft {
  name: string;
  center: Position;
  radius: number;
}

class SaveZone extends LitElement {
  hass!: Hass;
  stop!: Visit;
  label?: string;
  text!: Messages;
  private draft?: Draft;
  private status: "idle" | "opening" | "saving" | "saved" | "failed" = "idle";
  private error = "";

  // Light DOM keeps the card's button and field styles.
  protected override createRenderRoot() {
    return this;
  }

  protected override render() {
    const { text } = this;
    if (this.status === "saved") return html`<span class="saved" role="status">${text.zoneSaved}</span>`;
    if (!this.draft)
      return html`<button aria-busy=${this.status === "opening"} @click=${() => void this.open()}>
        ${text.saveZone}
      </button>`;
    const draft = this.draft;
    const saving = this.status === "saving";
    const name = draft.name.trim().toLowerCase();
    const taken = Object.entries(this.hass.states).some(
      ([entity, state]) => entity.startsWith("zone.") && state?.attributes.friendly_name?.toLowerCase() === name,
    );
    return html`<form
      class="zone"
      aria-busy=${saving}
      @submit=${(event: Event) => {
        event.preventDefault();
        void this.save(draft);
      }}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Escape") void this.close();
      }}
    >
      <label class="name">
        <small>${text.zoneName}</small>
        <input
          .value=${draft.name}
          required
          @input=${(event: Event) => {
            draft.name = (event.target as HTMLInputElement).value;
            this.requestUpdate();
          }}
        />
      </label>
      <span class="choices">
        <button type="submit" ?disabled=${saving || !name}>${text.save}</button>
        <button type="button" @click=${() => void this.close()}>${text.cancel}</button>
      </span>
      <span class="area">
        ${text.zoneArea.replace(
          "{radius}",
          new Intl.NumberFormat(this.hass.language, { style: "unit", unit: "meter" }).format(draft.radius),
        )}
      </span>
      ${taken ? html`<span class="note">${text.zoneExists}</span>` : nothing}
      ${
        this.status === "failed"
          ? html`<span role="alert">${text.zoneFailed}${this.error ? html`: ${this.error}` : nothing}</span>`
          : nothing
      }
    </form>`;
  }

  private async open() {
    this.status = "opening";
    this.requestUpdate();
    const { center } = this.stop;
    const near = (await frequent(this.hass))
      .map((place) => ({ place, away: meters(place.center, center) }))
      .filter(({ place, away }) => away <= place.radius);
    const place = near.sort((left, right) => left.away - right.away).at(0)?.place;
    const name = this.label ?? place?.name ?? "";
    this.draft = place
      ? { name, center: place.center, radius: Math.min(largestRadius, Math.round(place.radius)) }
      : { name, center, radius: defaultRadius };
    this.status = "idle";
    this.requestUpdate();
    await this.updateComplete;
    this.querySelector("input")?.focus();
  }

  private async close() {
    this.draft = undefined;
    this.requestUpdate();
    await this.updateComplete;
    this.querySelector("button")?.focus();
  }

  private async save({ name, center: [longitude, latitude], radius }: Draft) {
    this.status = "saving";
    this.requestUpdate();
    try {
      await this.hass.callWS({
        type: "zone/create",
        name: name.trim(),
        latitude,
        longitude,
        radius,
        icon: "mdi:map-marker",
      });
      this.status = "saved";
    } catch (error) {
      // Home Assistant rejects with its own error object, which carries a message as an Error does.
      this.error = (error as { message?: string }).message ?? "";
      this.status = "failed";
    }
    this.requestUpdate();
  }
}

customElements.define("route-timeline-save-zone", SaveZone);

declare global {
  interface HTMLElementTagNameMap {
    "route-timeline-save-zone": SaveZone;
  }
}

extend({
  actions({ segment }, { hass, text, placeName, config }) {
    if (!("center" in segment) || segment.zone || config.show_save_zone === false) return [];
    return [
      html`<route-timeline-save-zone
        .hass=${hass}
        .stop=${segment}
        .label=${placeName(segment)}
        .text=${text}
      ></route-timeline-save-zone>`,
    ];
  },
});
