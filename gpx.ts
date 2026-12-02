/**
 * Minimal GPX 1.1 writer: one track, one segment, points with elevation and
 * time. Written by hand (instead of a library) to keep the browser bundle
 * small and free of Node-only dependencies.
 */

export interface GeoPoint {
  lat: number;
  lng: number;
  ele: number;
  /** UTC epoch milliseconds. */
  time: number;
}

const GPX_OPEN =
  '<gpx creator="iski-gpx" version="1.1" xmlns="http://www.topografix.com/GPX/1/1" ' +
  'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
  'xsi:schemaLocation="http://www.topografix.com/GPX/1/1 https://www.topografix.com/GPX/1/1/gpx.xsd">';

/** Escapes text content for XML. */
export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(
    />/g,
    "&gt;",
  );
}

/** Plain decimal notation (xsd:decimal has no exponents). */
export function decimal(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`not a finite number: ${n}`);
  const s = String(n);
  return /e/i.test(s) ? n.toFixed(12).replace(/\.?0+$/, "") : s;
}

const isoTime = (ms: number) => new Date(ms).toISOString();

/** One GPX track; `desc` documents where the data and timestamps came from. */
export function toGpx(
  points: GeoPoint[],
  { name, desc, start }: { name: string; desc: string; start?: number },
): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    GPX_OPEN,
    "  <metadata>",
    `    <name>${escapeXml(name)}</name>`,
    `    <desc>${escapeXml(desc)}</desc>`,
    `    <time>${isoTime(start ?? points[0]?.time ?? 0)}</time>`,
    "  </metadata>",
    "  <trk>",
    `    <name>${escapeXml(name)}</name>`,
    `    <desc>${escapeXml(desc)}</desc>`,
    "    <trkseg>",
  ];
  for (const p of points) {
    lines.push(
      `      <trkpt lat="${decimal(p.lat)}" lon="${decimal(p.lng)}">`,
      `        <ele>${decimal(p.ele)}</ele>`,
      `        <time>${isoTime(p.time)}</time>`,
      "      </trkpt>",
    );
  }
  lines.push("    </trkseg>", "  </trk>", "</gpx>");
  return lines.join("\n");
}
