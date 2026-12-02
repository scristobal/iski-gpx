/**
 * Cross-site check: each iski.app GPX against the iski.cc GPX of the same
 * recording — times at the same places must agree.
 *
 *   deno run --allow-read=out .claude/skills/gpx-timestamps/scripts/app_vs_cc.ts [out]
 *
 * Exits 1 if any pair disagrees by 55 min or more (a time-zone / labelling
 * error is a whole hour). 30–55 min is listed for a look: repeated lift laps can
 * pair different laps. Lists iski.app tracks
 * without an iski.cc counterpart (days that exist on one site only).
 */

type Point = { lat: number; lon: number; t: number };

const root = Deno.args[0] ?? "out";

async function loadGpxDir(dir: string): Promise<Map<string, Point[]>> {
  const tracks = new Map<string, Point[]>();
  for await (const entry of Deno.readDir(dir)) {
    if (!entry.name.endsWith(".gpx")) continue;
    const xml = await Deno.readTextFile(`${dir}/${entry.name}`);
    const points: Point[] = [];
    for (
      const m of xml.matchAll(
        /<trkpt lat="([-\d.]+)" lon="([-\d.]+)">[\s\S]*?<time>([^<]+)<\/time>/g,
      )
    ) points.push({ lat: +m[1], lon: +m[2], t: Date.parse(m[3]) });
    if (points.length) tracks.set(entry.name.replace(/\.gpx$/, ""), points);
  }
  return tracks;
}

const app = await loadGpxDir(`${root}/iski.app/gpx`);
const cc = [...(await loadGpxDir(`${root}/iski.cc/gpx`))].map(([id, p]) => ({
  id,
  p,
  from: p[0].t,
  to: p.at(-1)!.t,
}));

const NEAR = (25 / 111_000) ** 2; // ~25 m, in squared degrees
const SLACK = 3 * 3600_000; // let label errors of up to 3 h show up
const abs: number[] = [];
const bad: string[] = [];
const look: string[] = [];
const unmatched: string[] = [];

for (const [id, p] of app) {
  const from = p[0].t, to = p.at(-1)!.t;
  let bestMedian = Infinity, bestId = "";
  for (const c of cc) {
    if (c.from > to + SLACK || c.to < from - SLACK) continue;
    const step = Math.max(1, Math.floor(p.length / 15));
    const diffs: number[] = [];
    for (let i = 0; i < p.length; i += step) {
      const q = p[i];
      const cos = Math.cos((q.lat * Math.PI) / 180);
      let best = Infinity, bestTime = 0;
      for (const r of c.p) {
        const dist = (r.lat - q.lat) ** 2 + ((r.lon - q.lon) * cos) ** 2;
        if (dist < best) [best, bestTime] = [dist, r.t];
      }
      if (best < NEAR) diffs.push((q.t - bestTime) / 1000);
    }
    if (diffs.length < 3) continue;
    diffs.sort((a, b) => Math.abs(a) - Math.abs(b));
    const median = diffs[Math.floor(diffs.length / 2)];
    if (Math.abs(median) < Math.abs(bestMedian)) {
      [bestMedian, bestId] = [median, c.id];
    }
  }
  if (!Number.isFinite(bestMedian)) {
    unmatched.push(`${id} ${new Date(from).toISOString().slice(0, 10)}`);
    continue;
  }
  abs.push(Math.abs(bestMedian));
  const line = `iski.app ${id} vs iski.cc ${bestId}: ${
    Math.round(bestMedian / 60)
  } min`;
  if (Math.abs(bestMedian) >= 55 * 60) bad.push(line);
  else if (Math.abs(bestMedian) >= 30 * 60) look.push(line);
}

abs.sort((a, b) => a - b);
console.log(
  `${abs.length} of ${app.size} iski.app tracks compared: ` +
    `${abs.filter((x) => x <= 60).length} within 1 min, ` +
    `${abs.filter((x) => x <= 300).length} within 5 min, median ${
      abs[Math.floor(abs.length / 2)] ?? "-"
    } s.`,
);
if (unmatched.length) {
  console.log(`Without iski.cc counterpart: ${unmatched.join(", ")}`);
}
if (look.length) {
  console.log(
    `30–55 min (likely lap pairing; compare first/last point times):\n${
      look.join("\n")
    }`,
  );
}
console.log(
  bad.length
    ? `Hour-level disagreements:\n${bad.join("\n")}`
    : "No hour-level disagreements.",
);
if (bad.length) Deno.exit(1);
