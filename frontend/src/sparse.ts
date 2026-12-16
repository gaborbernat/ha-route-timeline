import { mdiDotsHorizontal } from "@mdi/js";

import { badge, extend, line } from "./extensions";

extend({
  badges: ({ segment }, { text }) =>
    "path" in segment && segment.sparse ? [badge(mdiDotsHorizontal, text.sparse)] : [],
  details: ({ segment }, { text }) =>
    "path" in segment && segment.sparse ? line(mdiDotsHorizontal, text.sparse) : null,
});
