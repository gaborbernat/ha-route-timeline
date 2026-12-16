import { html, type TemplateResult } from "lit";

import type { Config } from "./editor";
import type { Hass, Row, Visit } from "./history";
import { icon } from "./icon";
import type { formatters, Messages } from "./locale";

export interface RowContext {
  hass: Hass;
  config: Config;
  text: Messages;
  format: ReturnType<typeof formatters>;
  rows: Row[];
  // Every row of the shown days, whatever the tracker filter, in the order the trackers are configured.
  all: Row[];
  // The car's drives a person's trip rode along in, when the list shows the person's trip in their place.
  ride: (row: Row) => Row[];
  // Picks a row's tracker and selects the row, for a row the list leaves out under every tracker.
  show: (row: Row) => void;
  // Extensions that load data after the first render ask the card to draw again once it arrives.
  refresh: () => void;
  // The name the row shows for a stop, so a detail can start from the same words.
  placeName: (visit: Visit) => string | undefined;
}

// Optional details plug in here so a collapsed row stays calm: badges only when they apply, everything else once the
// row is selected.
export interface RowExtension {
  badges?(row: Row, context: RowContext): TemplateResult[];
  details?(row: Row, context: RowContext): TemplateResult | null;
  actions?(row: Row, context: RowContext): TemplateResult[];
}

const extensions: RowExtension[] = [];

export function extend(extension: RowExtension) {
  extensions.push(extension);
}

export function badges(row: Row, context: RowContext) {
  return extensions.flatMap((extension) => extension.badges?.(row, context) ?? []).slice(0, 2);
}

export function details(row: Row, context: RowContext) {
  return extensions.map((extension) => extension.details?.(row, context) ?? null).filter((item) => item !== null);
}

export function actions(row: Row, context: RowContext) {
  return extensions.flatMap((extension) => extension.actions?.(row, context) ?? []);
}

export function badge(path: string, label: string, count?: number) {
  return html`<span class="badge" title=${label} aria-label=${label}>${icon(path)}${count ?? null}</span>`;
}

export function line(path: string, content: unknown) {
  return html`<p class="line">${icon(path)}<span>${content}</span></p>`;
}
