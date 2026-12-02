import { BaseBuilder, buildGPX } from "gpx-builder";

export interface GeoPoint {
  lat: number;
  lng: number;
  ele: number;
  /** UTC epoch milliseconds. */
  time: number;
}

/** One GPX track; `desc` documents where the data and timestamps came from. */
export function toGpx(
  points: GeoPoint[],
  { name, desc, start }: { name: string; desc: string; start?: number },
): string {
  const { Metadata, Point, Segment, Track } = BaseBuilder.MODELS;
  const gpx = new BaseBuilder()
    .setMetadata(
      new Metadata({
        name,
        desc,
        time: new Date(start ?? points[0]?.time ?? 0),
      }),
    )
    .setTracks([
      new Track(
        [
          new Segment(
            points.map((p) =>
              new Point(p.lat, p.lng, { ele: p.ele, time: new Date(p.time) })
            ),
          ),
        ],
        { name, desc },
      ),
    ]);
  return buildGPX(gpx.toObject());
}
