import type { Config } from "./editor";
export type Position = [number, number];
interface Interval {
  start: number;
  end: number;
}
type Visit = Interval & { center: Position; place: string | null; zone: string | null };
type Trip = Interval & { path: Position[]; distance_m: number; activity: string | null };
type Segment = Visit | Trip;
type Tracks = Partial<Record<string, Segment[]>>;
export interface Row {
  entity: string;
  name: string;
  color: string;
  segment: Segment;
}
export interface Hass {
  connected: boolean;
  config: { time_zone: string; unit_system: { length: string } };
  states: Partial<
    Record<
      string,
      {
        attributes: {
          friendly_name?: string;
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
    subscribeMessage(callback: (day: string) => void, request: { type: string }): Promise<() => Promise<void>>;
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

export function distance(meters: number, unit: string) {
  const miles = unit === "mi";
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
    style: "unit",
    unit: miles ? "mile" : "kilometer",
  }).format(meters / (miles ? 1609.344 : 1000));
}

export class History {
  readonly groups = new Map<string, Row[]>();
  range: string[] = [];
  private readonly failures = new Set<string>();
  private subscriptionError = false;

  get error() {
    if (this.subscriptionError) return "Cannot subscribe. Check the integration and administrator access.";
    return this.failures.size ? "Unable to load " + [...this.failures].join(", ") : "";
  }
  private readonly pending = new Set<string>();
  private reading = false;
  private active = true;
  private unsubscribe?: () => Promise<void>;

  constructor(
    private readonly hass: Hass,
    private readonly config: Config,
    private readonly update: () => void,
  ) {}

  get loading() {
    return this.reading;
  }

  async start(day: string) {
    try {
      const release = await this.hass.connection.subscribeMessage(
        (changed) => {
          this.refresh(changed);
        },
        { type: "route_timeline/subscribe" },
      );
      if (!this.active) {
        await release();
        return;
      }
      this.unsubscribe = release;
      this.navigate(this.range[0] ?? day);
    } catch {
      this.subscriptionError = true;
      this.update();
    }
  }

  refresh(changed = "*") {
    for (const date of this.range) if (changed === "*" || changed === date) this.pending.add(date);
    void this.read();
  }

  navigate(day: string) {
    this.range = dates(day, this.config.days ?? 1);
    this.failures.clear();
    for (const old of this.groups.keys()) if (!this.range.includes(old)) this.groups.delete(old);
    for (const old of this.pending) this.groups.delete(old);
    this.pending.clear();
    for (const current of this.range) if (!this.groups.has(current)) this.pending.add(current);
    void this.read();
    this.update();
  }

  private async read() {
    if (!this.unsubscribe || this.reading || !this.pending.size) return;
    this.reading = true;
    while (this.pending.size) {
      const [date] = this.pending;
      this.pending.delete(date);
      try {
        const tracks = await this.hass.callWS<Tracks>({ type: "route_timeline/day", date });
        if (this.active && this.range.includes(date)) {
          this.failures.delete(date);
          this.groups.set(date, this.rows(tracks));
          if (this.groups.size === 1 && this.pending.size) this.update();
        }
      } catch {
        if (this.range.includes(date)) this.failures.add(date);
      }
    }
    this.reading = false;
    if (this.active) this.update();
  }

  private rows(tracks: Tracks) {
    const rows: Row[] = [];
    const entities: NonNullable<Config["entities"]> = this.config.entities?.length
      ? this.config.entities
      : Object.keys(tracks).map((entity) => ({ entity }));
    const colors = ["#147d83", "#ad4c25", "#6d56b3", "#2977bf"];
    entities.forEach(({ entity, name, color }, index) => {
      for (const segment of tracks[entity] ?? [])
        rows.push({
          entity,
          segment,
          name: name ?? this.hass.states[entity]?.attributes.friendly_name ?? entity,
          color: color ?? colors[index % colors.length],
        });
    });
    rows.sort((left, right) => left.segment.start - right.segment.start);
    if (this.config.reverse_timeline_order) rows.reverse();
    return rows;
  }

  stop() {
    this.active = false;
    this.pending.clear();
    void this.unsubscribe?.().catch(() => undefined);
  }
}
