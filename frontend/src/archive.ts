import { mdiHistory } from "@mdi/js";

import { extend, line } from "./extensions";

// An archived day computed under other settings may differ from what the current ones would give.
extend({
  details: ({ segment }, { text }) => (segment.archived === "stale" ? line(mdiHistory, text.staleArchive) : null),
});
