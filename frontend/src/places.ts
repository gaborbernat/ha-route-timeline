import pRetry, { AbortError } from "p-retry";

import type { Hass, Position, Row } from "./history";

// Retrying cannot set up a missing integration or fix a rejected request, only a failed or lost lookup.
const final = new Set(["not_loaded", "unknown_command", "unauthorized", "invalid_format"]);

export class Places {
  private readonly names = new Map<string, string | null>();
  private readonly pending = new Map<string, Position>();
  private readonly unavailable = new Set<string>();
  private busy = false;

  constructor(
    private readonly hass: Pick<Hass, "callWS">,
    private readonly update: () => void,
  ) {}

  name(center: Position) {
    return this.names.get(center.join(","));
  }

  show(rows: Row[]) {
    this.pending.clear();
    for (const { segment } of rows) {
      if ("center" in segment && !segment.zone && this.name(segment.center) === undefined)
        this.pending.set(segment.center.join(","), segment.center);
    }
    if (!this.busy) void this.lookup();
  }

  // A lookup sent while Google Places was not loaded yet, such as right after a restart, failed for good.
  loaded() {
    for (const key of this.unavailable) this.names.delete(key);
    const retry = this.unavailable.size > 0;
    this.unavailable.clear();
    return retry;
  }

  private async lookup() {
    this.busy = true;
    while (this.pending.size) {
      const [[key, position]] = this.pending;
      this.pending.delete(key);
      this.names.set(key, null);
      // Only the first attempt holds the queue, so one failing stop does not delay the names of the others.
      const attempted = Promise.withResolvers<undefined>();
      void pRetry(() => this.nearby(key, position), {
        retries: 2,
        minTimeout: 30000,
        randomize: true,
        onFailedAttempt: () => {
          attempted.resolve(undefined);
        },
      })
        .then(
          (result) => {
            this.names.set(key, result?.name ?? null);
            if (result) this.update();
          },
          () => undefined,
        )
        .finally(() => {
          attempted.resolve(undefined);
        });
      await attempted.promise;
    }
    this.busy = false;
  }

  private async nearby(key: string, [longitude, latitude]: Position) {
    try {
      return await this.hass.callWS<{ name: string } | null>({ type: "google_places/nearby", latitude, longitude });
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      const failure = new Error(message ?? String(error));
      if (code === "not_loaded" || code === "unknown_command") this.unavailable.add(key);
      throw final.has(code ?? "") ? new AbortError(failure) : failure;
    }
  }
}
