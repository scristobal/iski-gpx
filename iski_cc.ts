import { z } from "zod";
import { loginIskiCc } from "./chrome_login.ts";
import { Delphi, tokenFromEnv } from "./delphi.ts";
import {
  errorMessage,
  exists,
  readTextIfExists,
  requireEnv,
  saveEnvVars,
} from "./env.ts";
import { type GeoPoint, toGpx } from "./gpx.ts";
import {
  DAY_MS,
  nearestStoredAs,
  startOfDay,
  type StoredAs,
  timeZoneAt,
  utcToWallClock,
  wallClockSeriesToUtc,
  wallClockToUtc,
} from "./timezone.ts";

/**
 * iski.cc exporter (API at delphi.iski.cc, OAuth 1.0a signed, see delphi.ts).
 *
 * Phase 1 archives every response verbatim under out/iski.cc/:
 *   tracks_list.json       GET /api/tracks_list_v3.json?selected_season=all
 *   raw/<id>.share.json    share geometry, ~3 s resolution:
 *                          GET share.iski.cc/shares/share_iski_analytics/tracks/<share-id>/geometry.json
 *                          { path: [{ lat, lng, elevation, time }] }, time = ms since LOCAL midnight.
 *                          Tracks never shared get a link via POST _links.share.href
 *                          (public link; skip with --no-share).
 *   raw/<id>.details.json  GET /api/tracks/<id>/details, ~500 points:
 *                          { track: "<lng>,<lat>,<ele>,<epoch s>,<segment> ..." }
 * Phase 2 builds gpx/<id>.gpx from those files only (best geometry per track).
 *
 * Timestamps: iski.cc stored older tracks' times as the local wall clock
 * labelled UTC (startdate until early 2020, details epochs 2018 to early
 * 2020). GPX times are therefore derived from the share geometry's wall clock
 * plus the real time zone at the track, never from a label.
 */

const API = "https://delphi.iski.cc";
const SHARE = "https://share.iski.cc";
export const CC_DIR = "out/iski.cc";

// ---------------------------------------------------------------- schemas

const hrefSchema = z.object({ href: z.string() });

export const trackSchema = z.object({
  id: z.coerce.string(),
  startdate: z.string().datetime({ offset: true }),
  resort_name: z.string().nullish(),
  _links: z.object({
    share: hrefSchema.optional(),
    shared: hrefSchema.optional(),
  }),
});

export type Track = z.infer<typeof trackSchema>;

const trackListSchema = z.object({
  _embedded: z.object({ tracks: z.array(z.unknown()) }),
});

const shareResponseSchema = z.object({ share_link: z.string() });

const sharePointSchema = z.object({
  lat: z.number(),
  lng: z.number(),
  elevation: z.number(),
  time: z.number(),
});
export type SharePoint = z.infer<typeof sharePointSchema>;

const geometrySchema = z.object({ path: z.array(sharePointSchema) });
const detailsSchema = z.object({ track: z.string().nullish() });

// ------------------------------------------------------------- timestamps

export { nearestStoredAs, type StoredAs };

/** ms-since-midnight values restart at 0 after midnight; make them monotonic. */
export function unwrapDayTimes(times: number[]): number[] {
  const out: number[] = [];
  let add = 0;
  for (const [i, t] of times.entries()) {
    if (i > 0 && t + add < out[i - 1] - DAY_MS / 2) add += DAY_MS;
    out.push(t + add);
  }
  return out;
}

/**
 * How share geometry counts "ms since local midnight": as the wall-clock
 * reading, or as time elapsed since midnight. They only differ on DST switch
 * days, and iSKI used both (older tracks the reading, newer ones elapsed).
 */
export type ShareClock = "wall" | "elapsed";

/**
 * Share geometry gives ms since local midnight; the time zone comes from the
 * coordinates. The local day and the two labelling questions (startdate stored
 * as UTC or wall clock, share times as wall clock or elapsed) are settled by
 * whichever combination puts the first point closest to the startdate.
 */
export function pointsFromShare(startdate: string, path: SharePoint[]) {
  const tz = timeZoneAt(path[0].lat, path[0].lng);
  const start = Date.parse(startdate);
  const sinceMidnight = unwrapDayTimes(path.map((p) => p.time));

  const toUtc = (day: number, clock: ShareClock, since: number[]) => {
    if (clock === "wall") {
      return wallClockSeriesToUtc(since.map((t) => day + t), tz);
    }
    const midnight = wallClockToUtc(day, tz);
    return since.map((t) => midnight + t);
  };

  let best:
    | { storedAs: StoredAs; clock: ShareClock; day: number; err: number }
    | undefined;
  for (const storedAs of ["utc", "local"] as const) {
    // Local day of the start, under each reading of the startdate.
    const day = startOfDay(
      storedAs === "utc" ? utcToWallClock(start, tz) : start,
    );
    for (const clock of ["wall", "elapsed"] as const) {
      const [first] = toUtc(day, clock, sinceMidnight.slice(0, 1));
      const err = storedAs === "utc"
        ? Math.abs(first - start)
        : Math.abs(utcToWallClock(first, tz) - start);
      if (!best || err < best.err) best = { storedAs, clock, day, err };
    }
  }
  const { storedAs, clock, day, err } = best!;

  const times = toUtc(day, clock, sinceMidnight);
  const points: GeoPoint[] = path.map((p, i) => ({
    lat: p.lat,
    lng: p.lng,
    ele: p.elevation,
    time: times[i],
  }));
  return {
    points,
    tz,
    startdateStoredAs: storedAs,
    shareClock: clock,
    mismatchMs: err,
  };
}

export interface DetailsPoint {
  lat: number;
  lng: number;
  ele: number;
  /** Epoch ms exactly as stored (real UTC or wall clock, see detailsStoredAs). */
  t: number;
}

/** Details points are "<lng>,<lat>,<ele>,<epoch>,<segment>" separated by spaces. */
export function parseDetailsTrack(track: string): DetailsPoint[] {
  return track.trim().split(/\s+/).map((raw) => {
    const [lng, lat, ele, t] = raw.split(",").map(Number);
    if (![lng, lat, ele, t].every(Number.isFinite)) {
      throw new Error(`unparseable point "${raw}"`);
    }
    // Epoch seconds (~1.8e9); accept milliseconds (~1.8e12) just in case.
    return { lat, lng, ele, t: t > 1e11 ? t : t * 1000 };
  });
}

/**
 * Details epochs are real UTC except for 2018 to early 2020 (wall clock). With
 * the startdate's labelling known, the reading of the first point that lands
 * closer to the real start wins.
 */
export function pointsFromDetails(
  startdate: string,
  pts: DetailsPoint[],
  startdateStoredAs: StoredAs,
) {
  const tz = timeZoneAt(pts[0].lat, pts[0].lng);
  const start = Date.parse(startdate);
  const realStart = startdateStoredAs === "utc"
    ? start
    : wallClockToUtc(start, tz);
  const errUtc = Math.abs(pts[0].t - realStart);
  const errLocal = Math.abs(wallClockToUtc(pts[0].t, tz) - realStart);
  const detailsStoredAs: StoredAs = errUtc <= errLocal ? "utc" : "local";

  const times = detailsStoredAs === "utc"
    ? pts.map((p) => p.t)
    : wallClockSeriesToUtc(pts.map((p) => p.t), tz);
  const points: GeoPoint[] = pts.map((p, i) => ({
    lat: p.lat,
    lng: p.lng,
    ele: p.ele,
    time: times[i],
  }));
  return {
    points,
    tz,
    detailsStoredAs,
    mismatchMs: Math.min(errUtc, errLocal),
  };
}

// ---------------------------------------------------------------- phase 1

function lastPathSegment(url: string): string {
  const id = new URL(url, API).pathname.split("/").filter(Boolean).at(-1);
  if (!id) throw new Error(`no id in "${url}"`);
  return id;
}

async function getShareId(
  track: Track,
  api: Delphi,
  allowCreate: boolean,
): Promise<string> {
  if (track._links.shared) return lastPathSegment(track._links.shared.href);
  if (!track._links.share) throw new Error("track has no share link");
  if (!allowCreate) throw new Error("not shared yet and --no-share given");
  const url = new URL(track._links.share.href, API).href;
  const { share_link } = shareResponseSchema.parse(
    await api.request("POST", url),
  );
  return lastPathSegment(share_link);
}

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GET ${new URL(url).pathname} -> HTTP ${res.status}`);
  }
  return res.text();
}

async function download(tracks: Track[], api: Delphi, allowShare: boolean) {
  const tally = { share: 0, details: 0, shareFailed: 0, failed: 0 };
  for (const [i, track] of tracks.entries()) {
    const prefix = `[${i + 1}/${tracks.length}] ${track.id} ${
      track.startdate.slice(0, 10)
    } ${track.resort_name ?? "?"}`;

    const shareFile = `${CC_DIR}/raw/${track.id}.share.json`;
    if (!(await exists(shareFile))) {
      try {
        const shareId = await getShareId(track, api, allowShare);
        const body = await getText(
          `${SHARE}/shares/share_iski_analytics/tracks/${shareId}/geometry.json?lang=en`,
        );
        JSON.parse(body);
        await Deno.writeTextFile(shareFile, body);
        tally.share++;
      } catch (e) {
        tally.shareFailed++;
        console.warn(`${prefix}: no share geometry (${errorMessage(e)})`);
      }
    }

    const detailsFile = `${CC_DIR}/raw/${track.id}.details.json`;
    if (!(await exists(detailsFile))) {
      try {
        const body = await api.text(
          "GET",
          `${API}/api/tracks/${track.id}/details?lang=en`,
        );
        JSON.parse(body);
        await Deno.writeTextFile(detailsFile, body);
        tally.details++;
      } catch (e) {
        tally.failed++;
        console.error(`${prefix}: ERROR details: ${errorMessage(e)}`);
      }
    }
  }
  return tally;
}

// ---------------------------------------------------------------- phase 2

interface Built {
  points: GeoPoint[];
  desc: string;
  source: "share" | "details";
}

const STORED = { utc: "UTC", local: "local wall clock labelled UTC" };

async function build(tracks: Track[]) {
  const shares = new Map<string, SharePoint[]>();
  const known: { start: number; storedAs: StoredAs }[] = [];
  const builtById = new Map<string, Built>();
  const tally = { share: 0, details: 0, noData: 0, warnings: 0 };
  const startdateLabels = { utc: 0, local: 0 };

  // Share geometry first: it also tells how each era labelled its startdate.
  for (const track of tracks) {
    const raw = await readTextIfExists(`${CC_DIR}/raw/${track.id}.share.json`);
    if (!raw) continue;
    const { path } = geometrySchema.parse(JSON.parse(raw));
    if (!path.length) continue;
    shares.set(track.id, path);
    const r = pointsFromShare(track.startdate, path);
    known.push({
      start: Date.parse(track.startdate),
      storedAs: r.startdateStoredAs,
    });
    startdateLabels[r.startdateStoredAs]++;
    if (r.mismatchMs > 15 * 60 * 1000) {
      tally.warnings++;
      console.warn(
        `${track.id}: first point is ${
          Math.round(r.mismatchMs / 60000)
        } min from the startdate`,
      );
    }
    builtById.set(track.id, {
      points: r.points,
      source: "share",
      desc:
        `iSKI track ${track.id} · geometry: iski.cc share geometry (ms since local midnight, ${
          r.shareClock === "wall" ? "clock reading" : "elapsed"
        }) · ` +
        `time zone ${r.tz} · iski.cc startdate was stored as ${
          STORED[r.startdateStoredAs]
        }`,
    });
  }

  for (const track of tracks) {
    if (builtById.has(track.id)) continue;
    const raw = await readTextIfExists(
      `${CC_DIR}/raw/${track.id}.details.json`,
    );
    const details = raw ? detailsSchema.parse(JSON.parse(raw)).track : null;
    if (!details?.trim()) {
      tally.noData++;
      console.warn(
        `${track.id} ${track.startdate.slice(0, 10)} ${
          track.resort_name ?? "?"
        }: iSKI has no GPS points for this track`,
      );
      continue;
    }
    const storedAs = nearestStoredAs(Date.parse(track.startdate), known) ??
      "utc";
    const r = pointsFromDetails(
      track.startdate,
      parseDetailsTrack(details),
      storedAs,
    );
    builtById.set(track.id, {
      points: r.points,
      source: "details",
      desc:
        `iSKI track ${track.id} · geometry: iski.cc details (~500 points) · time zone ${r.tz} · ` +
        `details times were stored as ${
          STORED[r.detailsStoredAs]
        }, startdate as ${STORED[storedAs]} (from neighbouring tracks)`,
    });
  }

  for (const track of tracks) {
    const b = builtById.get(track.id);
    if (!b) continue;
    const tz = timeZoneAt(b.points[0].lat, b.points[0].lng);
    const localDate = new Date(utcToWallClock(b.points[0].time, tz))
      .toISOString().slice(0, 10);
    await Deno.writeTextFile(
      `${CC_DIR}/gpx/${track.id}.gpx`,
      toGpx(b.points, {
        name: `${track.resort_name ?? "Unknown resort"} ${localDate}`,
        desc: b.desc,
      }),
    );
    tally[b.source]++;
  }
  return { ...tally, startdateLabels };
}

// ------------------------------------------------------------------- main

function parseTrackList(listBody: string): Track[] {
  const tracks: Track[] = [];
  for (
    const item of trackListSchema.parse(JSON.parse(listBody))._embedded.tracks
  ) {
    const parsed = trackSchema.safeParse(item);
    if (parsed.success) tracks.push(parsed.data);
    else {console.error(
        `ERROR unexpected track shape: ${errorMessage(parsed.error)}`,
      );}
  }
  return tracks;
}

export async function exportIskiCc(
  { allowShare, profileParent, offline }: {
    allowShare: boolean;
    profileParent: string;
    /** Only rebuild GPX from the archive; no network. */
    offline: boolean;
  },
) {
  console.info("== iski.cc");
  await Deno.mkdir(`${CC_DIR}/raw`, { recursive: true });
  await Deno.mkdir(`${CC_DIR}/gpx`, { recursive: true });

  let tracks: Track[];
  if (offline) {
    const listBody = await readTextIfExists(`${CC_DIR}/tracks_list.json`);
    if (!listBody) {
      throw new Error(
        `No ${CC_DIR}/tracks_list.json yet; run without --offline first.`,
      );
    }
    tracks = parseTrackList(listBody);
  } else {
    tracks = await downloadAll(allowShare, profileParent);
  }

  const b = await build(tracks);
  console.info(
    `Built ${
      b.share + b.details
    } GPX in ./${CC_DIR}/gpx: ${b.share} from share geometry, ` +
      `${b.details} from details, ${b.noData} without GPS data. Startdates stored as ` +
      `UTC: ${b.startdateLabels.utc}, as local wall clock: ${b.startdateLabels.local}.`,
  );
}

async function downloadAll(allowShare: boolean, profileParent: string) {
  const consumer = {
    consumerKey: requireEnv("ISKI_CONSUMER_KEY"),
    consumerSecret: requireEnv("ISKI_CONSUMER_SECRET"),
  };
  const api = new Delphi(consumer, tokenFromEnv(), async (reason) => {
    console.info(
      `${reason} Log in to iSKI in the Chrome window that opens; it closes by itself once you're in.`,
    );
    const token = await loginIskiCc({ profileParent });
    await saveEnvVars({
      ISKI_OAUTH_TOKEN: token.token,
      ISKI_OAUTH_TOKEN_SECRET: token.tokenSecret,
    });
    console.info("Logged in; token saved to .env.");
    return token;
  });

  const listBody = await api.text(
    "GET",
    `${API}/api/tracks_list_v3.json?selected_season=all&lang=en`,
  );
  await Deno.writeTextFile(`${CC_DIR}/tracks_list.json`, listBody);
  const tracks = parseTrackList(listBody);

  const dl = await download(tracks, api, allowShare);
  console.info(
    `Downloaded: ${dl.share} share geometries, ${dl.details} details ` +
      `(${dl.shareFailed} tracks without share geometry, ${dl.failed} errors).`,
  );
  return tracks;
}
