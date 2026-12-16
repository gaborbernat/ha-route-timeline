import { mdiBatteryHigh, mdiLightningBolt } from "@mdi/js";

import { badge, extend, line, type RowContext } from "./extensions";
import type { Trip } from "./history";
import { imperial } from "./locale";

extend({
  badges({ segment }, { text }) {
    return "center" in segment && segment.charging_s ? [badge(mdiLightningBolt, text.charging)] : [];
  },
  details({ segment }, context) {
    const battery = segment.battery ? levels(segment.battery, context) : null;
    if ("center" in segment) {
      if (!segment.charging_s) return null;
      const added = segment.charged_kwh === undefined ? null : kwh(segment.charged_kwh, context);
      const charged = added
        ? context.text.charged
            .replace("{energy}", added)
            .replace("{duration}", context.format.duration(segment.charging_s))
        : context.format.duration(segment.charging_s);
      return line(mdiLightningBolt, battery ? charged + " · " + battery : charged);
    }
    if (segment.energy_kwh === undefined) return battery ? line(mdiBatteryHigh, battery) : null;
    const used = context.text.used.replace("{energy}", kwh(segment.energy_kwh, context));
    const parts = [used, efficiency(segment, segment.energy_kwh, context), battery].filter((part) => part !== null);
    return line(mdiBatteryHigh, parts.join(" · "));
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

function levels([start, end]: [number, number], { hass }: RowContext) {
  const percent = new Intl.NumberFormat(hass.language, { style: "percent", maximumFractionDigits: 0 });
  return percent.format(start / 100) + " → " + percent.format(end / 100);
}
