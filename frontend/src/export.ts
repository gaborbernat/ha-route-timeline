import type { Feature, FeatureCollection, Position } from "geojson";

import type { Row } from "./history";

export type Format = "gpx" | "geojson";

// Only trips with point times can be exported; a backend older than the card sends none.
export function exportable(rows: Row[]) {
  return rows.some(({ segment }) => "times" in segment && segment.times);
}

export async function download(rows: Row[], name: (row: Row) => string, format: Format, file: string) {
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
  // The GPX writer reads a fourth coordinate as the time, after an elevation it leaves out when unknown. GeoJSON has no
  // time per position, so it gets coordinateProperties.times, the convention mapping tools read and write.
  const at = (position: Position, time: string) => (format === "gpx" ? [...position, undefined, time] : position);
  const features = rows.flatMap((row): Feature[] => {
    const { segment } = row;
    const properties = { tracker: name(row), start: iso(segment.start), end: iso(segment.end) };
    if ("center" in segment)
      return [
        {
          type: "Feature",
          properties: { ...properties, name: segment.zone ?? segment.place ?? undefined },
          geometry: { type: "Point", coordinates: at(segment.center, properties.start) as Position },
        },
      ];
    if (!segment.times) return [];
    let moment = segment.start;
    const times = segment.times.map((delta) => iso((moment += delta)));
    return [
      {
        type: "Feature",
        properties: {
          ...properties,
          name: [properties.tracker, segment.activity].filter(Boolean).join(" · "),
          activity: segment.activity,
          distance_m: Math.round(segment.distance_m),
          coordinateProperties: { times },
        },
        geometry: {
          type: "LineString",
          coordinates: segment.path.map((position, index) => at(position, times[index]) as Position),
        },
      },
    ];
  });
  const data: FeatureCollection = { type: "FeatureCollection", features };
  const body =
    format === "gpx"
      ? new XMLSerializer().serializeToString(
          (await import("@dwayneparton/geojson-to-gpx")).default(data, {
            creator: "Route Timeline",
            metadata: { name: file },
          }),
        )
      : JSON.stringify(data);
  const link = document.createElement("a");
  link.download = file + "." + format;
  link.href = URL.createObjectURL(
    new Blob([body], { type: format === "gpx" ? "application/gpx+xml" : "application/geo+json" }),
  );
  link.click();
  URL.revokeObjectURL(link.href);
}
