/**
 * iski.cc cross-check: for tracks with both share geometry and details, the
 * details points (era-corrected) must have the same times as the share points
 * at the same places. Different labelling eras make this a strong test.
 *
 *   deno run --allow-read=out .claude/skills/gpx-timestamps/scripts/share_vs_details.ts [out]
 *
 * Exits 1 if any track disagrees by 55 min or more (a labelling error is a
 * whole hour); smaller offsets come from repeated lift laps.
 */

import {
  parseDetailsTrack,
  pointsFromDetails,
  pointsFromShare,
  type SharePoint,
} from "../../../../iski_cc.ts";

const root = Deno.args[0] ?? "out";
const raw = `${root}/iski.cc/raw`;
const list = JSON.parse(
  await Deno.readTextFile(`${root}/iski.cc/tracks_list.json`),
)._embedded.tracks as { id: number; startdate: string }[];

async function readJson(
  path: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch {
    return undefined;
  }
}

const byYear: Record<string, { n: number; within60s: number }> = {};
const bad: string[] = [];
const MAX_ROUNDS = 12;
const NEAR = (30 / 111_000) ** 2; // ~30 m, in squared degrees

for (const t of list) {
  const share = (await readJson(`${raw}/${t.id}.share.json`))?.path as
    | SharePoint[]
    | undefined;
  const details = (await readJson(`${raw}/${t.id}.details.json`))?.track as
    | string
    | undefined;
  if (!share?.length || !details?.trim()) continue;

  const s = pointsFromShare(t.startdate, share);
  const d = pointsFromDetails(
    t.startdate,
    parseDetailsTrack(details),
    s.startdateStoredAs,
  );
  const step = Math.max(1, Math.floor(d.points.length / MAX_ROUNDS));
  const diffs: number[] = [];
  for (let i = 0; i < d.points.length; i += step) {
    const dp = d.points[i];
    const cos = Math.cos((dp.lat * Math.PI) / 180);
    let best = Infinity, bestTime = 0;
    for (const sp of s.points) {
      if (Math.abs(sp.time - dp.time) > 3 * 3600_000) continue;
      const dist = (sp.lat - dp.lat) ** 2 + ((sp.lng - dp.lng) * cos) ** 2;
      if (dist < best) [best, bestTime] = [dist, sp.time];
    }
    if (best < NEAR) diffs.push(Math.abs(bestTime - dp.time) / 1000);
  }
  if (!diffs.length) continue;
  diffs.sort((a, b) => a - b);
  const median = diffs[Math.floor(diffs.length / 2)];
  const year = t.startdate.slice(0, 4);
  byYear[year] ??= { n: 0, within60s: 0 };
  byYear[year].n++;
  if (median <= 60) byYear[year].within60s++;
  if (median >= 55 * 60) {
    bad.push(
      `${t.id} ${t.startdate.slice(0, 10)}: ${Math.round(median / 60)} min`,
    );
  }
}

for (const [year, v] of Object.entries(byYear).sort()) {
  console.log(`${year}: ${v.within60s}/${v.n} tracks within 60 s`);
}
console.log(
  bad.length
    ? `Hour-level disagreements:\n${bad.join("\n")}`
    : "No hour-level disagreements.",
);
if (bad.length) Deno.exit(1);
