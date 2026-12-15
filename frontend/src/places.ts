import type { Hass, Position, Row } from "./history";

export class Places {
  private readonly names = new Map<string, string | null>();
  private readonly pending = new Map<string, Position>();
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

  private async lookup() {
    this.busy = true;
    while (this.pending.size) {
      const [[key, [longitude, latitude]]] = this.pending;
      this.pending.delete(key);
      this.names.set(key, null);
      const result = await this.hass
        .callWS<{ name: string } | null>({ type: "google_places/nearby", latitude, longitude })
        .catch(() => null);
      this.names.set(key, result?.name ?? null);
      if (result) this.update();
    }
    this.busy = false;
  }
}
