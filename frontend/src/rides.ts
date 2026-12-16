import { mdiAccountMultiple } from "@mdi/js";

import { extend, line } from "./extensions";

extend({
  details({ segment }, { hass, rows, text }) {
    if (!("path" in segment) || !segment.riders?.length) return null;
    const names = segment.riders.map(
      (entity) =>
        rows.find((row) => row.entity === entity)?.name ?? hass.states[entity]?.attributes.friendly_name ?? entity,
    );
    return line(mdiAccountMultiple, text.riders.replace("{names}", new Intl.ListFormat(hass.language).format(names)));
  },
});
