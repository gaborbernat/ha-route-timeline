export type Position = [number, number];
type Interval = { start: number; end: number };
export type Visit = Interval & { center: Position; place: string | null; zone: string | null };
export type Trip = Interval & { path: Position[]; distance_m: number; activity: string | null };
export type Segment = Visit | Trip;
export type Tracks = Record<string, Segment[]>;
export type Row = { entity: string; name: string; color: string; segment: Segment };
export type Hass = {
  config: { time_zone: string; unit_system: { length: string } };
  states: Record<
    string,
    {
      attributes: { friendly_name?: string; latitude?: number; longitude?: number; radius?: number; passive?: boolean };
    }
  >;
  callWS<T>(request: Record<string, unknown>): Promise<T>;
  connection: {
    subscribeMessage(callback: (day: string) => void, request: { type: string }): Promise<() => Promise<void>>;
  };
};

export function dates(end: string, count: number) {
  const date = new Date(end + "T00:00:00Z");
  return Array.from({ length: count }, () => {
    const day = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() - 1);
    return day;
  });
}

export function distance(metres: number, unit: string) {
  const miles = unit === "mi";
  return new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 2,
    style: "unit",
    unit: miles ? "mile" : "kilometer",
  }).format(metres / (miles ? 1609.344 : 1000));
}
