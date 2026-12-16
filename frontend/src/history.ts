import type { Config } from "./editor";
import type { Messages } from "./locale";

export type Position = [number, number];
interface Interval {
  start: number;
  end: number;
}
export type Visit = Interval & {
  center: Position;
  place: string | null;
  zone: string | null;
  place_id?: string;
  visits?: number;
  charging_s?: number;
  charged_kwh?: number;
  battery?: [number, number];
  // An archived day saved under other settings or an older engine than the one running now.
  archived?: "stale";
};
export type Trip = Interval & {
  path: Position[];
  distance_m: number;
  activity: string | null;
  // Parallel to path: seconds since the previous point (the first since start) and accuracy in meters, 0 when unknown.
  // Both are missing while Home Assistant still runs the backend from before the card was updated.
  times?: number[];
  accuracy?: number[];
  sparse?: boolean;
  vehicle?: string;
  riders?: string[];
  energy_kwh?: number;
  battery?: [number, number];
  odometer_m?: number;
  archived?: "stale";
};
export type Segment = Visit | Trip;
type Tracks = Partial<Record<string, Segment[]>>;
export interface Tracker {
  entity: string;
  name?: string;
  color: string;
}
export interface Row extends Tracker {
  segment: Segment;
}
export interface Hass {
  language?: string;
  locale?: { time_format: "language" | "system" | "12" | "24"; first_weekday?: string };
  localize?: (key: string, values?: Record<string, string>) => string;
  themes?: { darkMode: boolean };
  connected: boolean;
  user?: { is_admin: boolean };
  config: { time_zone: string; unit_system: { length: string }; components: string[] };
  states: Partial<
    Record<
      string,
      {
        attributes: {
          friendly_name?: string;
          entity_picture?: string;
          latitude?: number;
          longitude?: number;
          radius?: number;
          passive?: boolean;
          source_type?: string;
        };
      }
    >
  >;
  callWS<T>(request: Record<string, unknown>): Promise<T>;
  connection: {
    subscribeMessage(
      callback: (day: string) => void,
      request: { type: string },
      options: { resubscribe: boolean },
    ): Promise<() => Promise<void>>;
  };
}

export function dates(end: string, count: number) {
  return Array.from({ length: count }, (_, index) => shift(end, -index));
}

export function shift(day: string, delta: number) {
  const date = new Date(day);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export class History {
  readonly groups = new Map<string, { rows: Row[]; trackers: Tracker[] }>();
  range: string[];
  private readonly colors = new Map<string, string>();
  private readonly failures = new Set<string>();
  private subscriptionError = false;

  error(text: Messages, day: (date: string) => string, language?: string) {
    if (this.subscriptionError) return text.subscribeError;
    if (!this.failures.size) return "";
    return text.loadError + " " + new Intl.ListFormat(language).format([...this.failures].sort().map(day));
  }

  // Asks again for the days that failed, or subscribes again when that failed.
  retry() {
    if (this.subscriptionError) {
      this.reconnect();
      return;
    }
    for (const date of this.failures) this.pending.add(date);
    void this.read();
  }
  private readonly pending = new Set<string>();
  private inFlight?: Set<string>;
  private active = true;
  private unsubscribe?: () => Promise<void>;
  private attempt = 0;
  private batch?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly hass: Hass,
    private readonly config: Config,
    day: string,
    private readonly update: () => void,
    private readonly changed: (date: string) => void,
  ) {
    this.range = dates(day, config.days ?? 1);
  }

  get trackers() {
    const result = new Map<string, Tracker>();
    for (const { trackers } of this.groups.values())
      for (const tracker of trackers) result.set(tracker.entity, tracker);
    return result;
  }

  get hasInitialRoutes() {
    return (
      this.groups.size + this.failures.size === this.range.length &&
      [...this.failures].every((date) => !this.pending.has(date)) &&
      [...this.groups.values()].some(({ rows }) => rows.length > 0)
    );
  }

  get loading() {
    return this.inFlight !== undefined;
  }

  // The websocket client resubscribes once, as soon as the socket reopens, and drops the subscription if Home
  // Assistant has not loaded the integration yet, which is the normal case right after a restart.
  reconnect() {
    this.attempt++;
    void this.unsubscribe?.().catch(() => undefined);
    this.unsubscribe = undefined;
    void this.start();
  }

  loaded() {
    if (this.subscriptionError) this.reconnect();
  }

  async start() {
    const attempt = this.attempt;
    try {
      const release = await this.hass.connection.subscribeMessage(
        (changed) => {
          this.changed(changed);
          this.refresh(changed);
        },
        { type: "route_timeline/subscribe" },
        { resubscribe: false },
      );
      if (!this.active || attempt !== this.attempt) {
        await release();
        return;
      }
      this.subscriptionError = false;
      this.unsubscribe = release;
      this.refresh();
      this.update();
    } catch {
      if (attempt !== this.attempt) return;
      this.subscriptionError = true;
      this.update();
    }
  }

  refresh(changed = "*") {
    if (!this.active) return;
    for (const date of this.range) if (changed === "*" || changed === date) this.pending.add(date);
    if (changed === "*") {
      void this.read();
      return;
    }
    // Trackers and their sensors report together, and each report makes the server rebuild the whole day.
    this.batch ??= setTimeout(() => {
      this.batch = undefined;
      void this.read();
    }, 5000);
  }

  navigate(day: string, count: number) {
    this.range = dates(day, count);
    this.failures.clear();
    for (const old of this.groups.keys()) if (!this.range.includes(old)) this.groups.delete(old);
    for (const old of this.pending) if (!this.range.includes(old)) this.pending.delete(old);
    for (const current of this.range) {
      if (!this.inFlight?.has(current) && !this.groups.has(current)) this.pending.add(current);
    }
    void this.read();
    this.update();
  }

  private async read() {
    if (!this.unsubscribe || this.inFlight || !this.pending.size) return;
    while (this.pending.size) {
      const batch = [...this.pending].sort();
      this.pending.clear();
      this.inFlight = new Set(batch);
      try {
        const days = await this.fetch(batch);
        for (const date of batch) {
          if (!this.active || !this.range.includes(date)) continue;
          this.failures.delete(date);
          this.groups.set(date, this.rows(days[date]));
        }
      } catch {
        for (const date of batch) {
          if (!this.range.includes(date)) continue;
          this.groups.delete(date);
          this.failures.add(date);
        }
      }
      // Publish each batch even when live updates keep the queue nonempty.
      if (this.pending.size) this.update();
    }
    this.inFlight = undefined;
    if (this.active) this.update();
  }

  private async fetch(batch: string[]) {
    if (batch.length > 1)
      try {
        return await this.hass.callWS<Record<string, Tracks>>({
          type: "route_timeline/days",
          start: batch[0],
          end: batch[batch.length - 1],
        });
      } catch (error) {
        // A card updated before Home Assistant restarts still talks to the previous backend.
        if ((error as { code?: string }).code !== "unknown_command") throw error;
      }
    const days = await Promise.all(batch.map((date) => this.hass.callWS<Tracks>({ type: "route_timeline/day", date })));
    return Object.fromEntries(batch.map((date, index) => [date, days[index]]));
  }

  private rows(tracks: Tracks) {
    const rows: Row[] = [];
    const entities: NonNullable<Config["entities"]> = this.config.entities?.length
      ? this.config.entities
      : Object.keys(tracks).map((entity) => ({ entity }));
    const colors = ["#007f83", "#7553c7", "#bf5724", "#2977bf"];
    const trackers: Tracker[] = [];
    const unique = new Map(entities.map((track) => [track.entity, track]));
    for (const { entity, name, color } of unique.values()) {
      const trackColor = color ?? this.colors.get(entity) ?? colors[this.colors.size % colors.length];
      this.colors.set(entity, trackColor);
      if (!tracks[entity]) continue;
      const tracker = {
        entity,
        name,
        color: trackColor,
      };
      trackers.push(tracker);
      for (const segment of tracks[entity]) rows.push({ ...tracker, segment });
    }
    rows.sort((left, right) => left.segment.start - right.segment.start);
    if (this.config.reverse_timeline_order) rows.reverse();
    return { rows, trackers };
  }

  stop() {
    this.active = false;
    this.pending.clear();
    clearTimeout(this.batch);
    void this.unsubscribe?.().catch(() => undefined);
  }
}
