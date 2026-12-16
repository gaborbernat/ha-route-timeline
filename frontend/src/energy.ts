import { mdiBatteryHigh, mdiLightningBolt } from "@mdi/js";
import { html, type TemplateResult } from "lit";

import { badge, extend, line, type RowContext } from "./extensions";
import type { Trip } from "./history";
import { imperial } from "./locale";
import { carried } from "./rides";

extend({
  badges({ segment }, { text }) {
    return "center" in segment && segment.charging_s ? [badge(mdiLightningBolt, text.charging)] : [];
  },
  details(row, context) {
    // A person who rode in the car shows the car's drive.
    const segment = carried(row.segment, context.ride(row));
    const battery = segment.battery ? levels(segment.battery, context) : null;
    if ("center" in segment) {
      if (!segment.charging_s) return null;
      const added = segment.charged_kwh === undefined ? null : kwh(segment.charged_kwh, context);
      const charged = added
        ? context.text.charged
            .replace("{energy}", added)
            .replace("{duration}", context.format.duration(segment.charging_s))
        : context.format.duration(segment.charging_s);
      return line(mdiLightningBolt, joined([charged, battery]));
    }
    if (segment.energy_kwh === undefined) return battery ? line(mdiBatteryHigh, battery) : null;
    const used = context.text.used.replace("{energy}", kwh(segment.energy_kwh, context));
    return line(mdiBatteryHigh, joined([used, efficiency(segment, segment.energy_kwh, context), battery]));
  },
});

function kwh(value: number, { hass }: RowContext) {
  return new Intl.NumberFormat(hass.language, { maximumFractionDigits: 1 }).format(value) + " kWh";
}

// A Tesla reports its odometer about once a mile, so only a long drive outweighs that step; the tracked path, which cuts
// corners between fixes, is closer on short ones.
function efficiency(segment: Trip, energy: number, { hass, config }: RowContext) {
  const meters =
    segment.odometer_m !== undefined && segment.odometer_m >= 16000 ? segment.odometer_m : segment.distance_m;
  if (!meters) return null;
  const miles = imperial(hass.config.unit_system.length, config.distance_unit);
  const per = (energy * 1000) / (meters / (miles ? 1609.344 : 1000));
  return new Intl.NumberFormat(hass.language, { maximumFractionDigits: 0 }).format(per) + (miles ? " Wh/mi" : " Wh/km");
}

// A level that did not change says nothing, and the pair never breaks across lines.
function levels([start, end]: [number, number], { hass, text }: RowContext) {
  const percent = new Intl.NumberFormat(hass.language, { style: "percent", maximumFractionDigits: 0 });
  if (percent.format(start / 100) === percent.format(end / 100)) return null;
  return html`<span class="pair"
    >${text.levels.replace("{start}", percent.format(start / 100)).replace("{end}", percent.format(end / 100))}</span
  >`;
}

function joined(parts: (string | TemplateResult | null)[]) {
  return parts.filter((part) => part !== null).map((part, index) => (index ? html` · ${part}` : part));
}
