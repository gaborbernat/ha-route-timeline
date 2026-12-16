import type { Feature, FeatureCollection, Position } from "geojson";

import type { Row, Segment } from "./history";
import { stays } from "./visits";

export type Format = "gpx" | "geojson";

// Only trips with point times can be exported; a backend older than the card sends none.
export function exportable(rows: Row[]) {
  return rows.some(({ segment }) => "times" in segment && segment.times);
}

export interface Names {
  tracker: (row: Row) => string;
  title: (segment: Segment) => string;
}

export async function download(rows: Row[], names: Names, format: Format, file: string) {
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
  // The GPX writer reads a fourth coordinate as the time, after an elevation it leaves out when unknown. GeoJSON has no
  // time per position, so it gets coordinateProperties.times, the convention mapping tools read and write.
  const at = (position: Position, time: string) => (format === "gpx" ? [...position, undefined, time] : position);
  // Midnight splits a stay into two rows; the file keeps it whole, from the arrival on.
  const segments = [...Map.groupBy(rows, ({ entity }) => entity).values()].flatMap((track) => {
    const sorted = track.sort((left, right) => left.segment.start - right.segment.start);
    const tracker = names.tracker(sorted[0]);
    const whole = stays(sorted.map(({ segment }) => segment));
    return [...whole, ...sorted.map(({ segment }) => segment).filter((segment) => "path" in segment)].map(
      (segment) => ({ segment, tracker }),
    );
  });
  const features = segments
    .sort((left, right) => left.segment.start - right.segment.start)
    .flatMap(({ segment, tracker }): Feature[] => {
      const properties = {
        name: names.title(segment),
        desc: tracker,
        tracker,
        start: iso(segment.start),
        end: iso(segment.end),
      };
      if ("center" in segment)
        return [
          {
            type: "Feature",
            properties,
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
  save(
    new Blob([body], { type: format === "gpx" ? "application/gpx+xml" : "application/geo+json" }),
    file + "." + format,
  );
}

// As Home Assistant's own fileDownload does: the companion apps read the link before the click returns, and Android
// fetches the blob after that, so the URL lives on for a while.
function save(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.style.display = "none";
  document.body.append(link);
  link.dispatchEvent(new MouseEvent("click"));
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(link.href);
  }, 10_000);
}
