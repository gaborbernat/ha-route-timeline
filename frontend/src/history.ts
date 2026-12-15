import type { Config } from "./editor";
import type { Messages } from "./locale";

export type Position = [number, number];
interface Interval {
  start: number;
  end: number;
}
type Visit = Interval & { center: Position; place: string | null; zone: string | null };
type Trip = Interval & { path: Position[]; distance_m: number; activity: string | null };
type Segment = Visit | Trip;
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
  locale?: { time_format: "language" | "system" | "12" | "24" };
  localize?: (key: string, values?: Record<string, string>) => string;
  themes?: { darkMode: boolean };
  connected: boolean;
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
  const date = new Date(end + "T00:00:00Z");
  return Array.from({ length: count }, () => {
    const day = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() - 1);
    return day;
  });
}

export class History {
  readonly groups = new Map<string, { rows: Row[]; trackers: Tracker[] }>();
  range: string[];
  private readonly colors = new Map<string, string>();
  private readonly failures = new Set<string>();
  private subscriptionError = false;

  error(text: Messages) {
    if (this.subscriptionError) return text.subscribeError;
    return this.failures.size ? text.loadError + " " + [...this.failures].join(", ") : "";
  }
  private readonly pending = new Set<string>();
  private inFlight?: string;
  private active = true;
  private unsubscribe?: () => Promise<void>;
  private attempt = 0;
  private batch?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly hass: Hass,
    private readonly config: Config,
    day: string,
    private readonly update: () => void,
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
      if (current !== this.inFlight && !this.groups.has(current)) this.pending.add(current);
    }
    void this.read();
    this.update();
  }

  private async read() {
    if (!this.unsubscribe || this.inFlight || !this.pending.size) return;
    // Publish each batch even when live updates keep the queue nonempty.
    let remaining = this.pending.size;
    while (this.pending.size) {
      const [date] = this.pending;
      this.inFlight = date;
      this.pending.delete(date);
      try {
        const tracks = await this.hass.callWS<Tracks>({ type: "route_timeline/day", date });
        if (this.active && this.range.includes(date)) {
          this.failures.delete(date);
          this.groups.set(date, this.rows(tracks));
        }
      } catch {
        if (this.range.includes(date)) {
          this.groups.delete(date);
          this.failures.add(date);
        }
      }
      remaining--;
      if (this.pending.size && (remaining === 0 || this.groups.size === 1)) this.update();
      if (remaining === 0) remaining = this.pending.size;
    }
    this.inFlight = undefined;
    if (this.active) this.update();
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
