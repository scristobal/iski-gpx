import { z } from "zod";
import type { Delphi } from "./delphi.ts";
import { type GeoPoint, toGpx } from "./gpx.ts";
import { errorMessage, getText, type Log, type Store } from "./io.ts";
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
 * Platform-neutral: storage and logging are injected (CLI and extension).
 *
 * Phase 1 archives every response verbatim under iski.cc/:
 *   tracks_list.json       GET /api/tracks_list_v3.json?selected_season=all
 *   raw/<id>.share.json    share geometry, ~3 s resolution:
 *                          GET share.iski.cc/shares/share_iski_analytics/tracks/<share-id>/geometry.json
 *                          { path: [{ lat, lng, elevation, time }] }, time = ms since LOCAL midnight.
 *                          Tracks never shared get a link via POST _links.share.href
 *                          (public link; only when allowShare is set).
 *   raw/<id>.details.json  GET /api/tracks/<id>/details, ~500 points:
 *                          { track: "<lng>,<lat>,<ele>,<epoch s>,<segment> ..." }
 * Phase 2 builds gpx/<id>.gpx from those files only (best geometry per track).
 *
 * Timestamps: iski.cc stored older tracks' times as the local wall clock
 * labelled UTC (startdate until early 2020, details epochs 2018 to early
 * 2020). GPX times are therefore derived from the share geometry's wall clock
 * plus the real time zone at the track, never from a label.
 */

export const API = "https://delphi.iski.cc";
const SHARE = "https://share.iski.cc";
export const CC_DIR = "iski.cc";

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
  if (!allowCreate) throw new Error("not shared yet (share links not enabled)");
  const url = new URL(track._links.share.href, API).href;
  const { share_link } = shareResponseSchema.parse(
    await api.request("POST", url),
  );
  return lastPathSegment(share_link);
}

async function download(
  tracks: Track[],
  { api, store, log, allowShare, signal }: Online & Common,
) {
  const tally = { share: 0, details: 0, shareFailed: 0, failed: 0 };
  for (const [i, track] of tracks.entries()) {
    signal?.throwIfAborted();
    log.progress?.("iski.cc download", i, tracks.length);
    const prefix = `[${i + 1}/${tracks.length}] ${track.id} ${
      track.startdate.slice(0, 10)
    } ${track.resort_name ?? "?"}`;

    const shareFile = `${CC_DIR}/raw/${track.id}.share.json`;
    if (!(await store.exists(shareFile))) {
      try {
        const shareId = await getShareId(track, api, allowShare);
        const body = await getText(
          `${SHARE}/shares/share_iski_analytics/tracks/${shareId}/geometry.json?lang=en`,
        );
        JSON.parse(body);
        await store.writeText(shareFile, body);
        tally.share++;
      } catch (e) {
        tally.shareFailed++;
        log.warn(`${prefix}: no share geometry (${errorMessage(e)})`);
      }
    }

    const detailsFile = `${CC_DIR}/raw/${track.id}.details.json`;
    if (!(await store.exists(detailsFile))) {
      try {
        const body = await api.text(
          "GET",
          `${API}/api/tracks/${track.id}/details?lang=en`,
        );
        JSON.parse(body);
        await store.writeText(detailsFile, body);
        tally.details++;
      } catch (e) {
        tally.failed++;
        log.error(`${prefix}: ERROR details: ${errorMessage(e)}`);
      }
    }
  }
  log.progress?.("iski.cc download", tracks.length, tracks.length);
  return tally;
}

// ---------------------------------------------------------------- phase 2

interface Built {
  points: GeoPoint[];
  desc: string;
  source: "share" | "details";
}

const STORED = { utc: "UTC", local: "local wall clock labelled UTC" };

async function build(tracks: Track[], { store, log, signal }: Common) {
  const known: { start: number; storedAs: StoredAs }[] = [];
  const builtById = new Map<string, Built>();
  const tally = { share: 0, details: 0, noData: 0 };
  const startdateLabels = { utc: 0, local: 0 };

  // Share geometry first: it also tells how each era labelled its startdate.
  for (const track of tracks) {
    signal?.throwIfAborted();
    const raw = await store.readText(`${CC_DIR}/raw/${track.id}.share.json`);
    if (!raw) continue;
    const { path } = geometrySchema.parse(JSON.parse(raw));
    if (!path.length) continue;
    const r = pointsFromShare(track.startdate, path);
    known.push({
      start: Date.parse(track.startdate),
      storedAs: r.startdateStoredAs,
    });
    startdateLabels[r.startdateStoredAs]++;
    if (r.mismatchMs > 15 * 60 * 1000) {
      log.warn(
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
    const raw = await store.readText(`${CC_DIR}/raw/${track.id}.details.json`);
    const details = raw ? detailsSchema.parse(JSON.parse(raw)).track : null;
    if (!details?.trim()) {
      tally.noData++;
      log.warn(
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

  let done = 0;
  for (const track of tracks) {
    signal?.throwIfAborted();
    log.progress?.("iski.cc GPX", done++, tracks.length);
    const b = builtById.get(track.id);
    if (!b) continue;
    const tz = timeZoneAt(b.points[0].lat, b.points[0].lng);
    const localDate = new Date(utcToWallClock(b.points[0].time, tz))
      .toISOString().slice(0, 10);
    await store.writeText(
      `${CC_DIR}/gpx/${track.id}.gpx`,
      toGpx(b.points, {
        name: `${track.resort_name ?? "Unknown resort"} ${localDate}`,
        desc: b.desc,
      }),
    );
    tally[b.source]++;
  }
  log.progress?.("iski.cc GPX", tracks.length, tracks.length);
  return { ...tally, startdateLabels };
}

// ------------------------------------------------------------------- main

function parseTrackList(listBody: string, log: Log): Track[] {
  const tracks: Track[] = [];
  for (
    const item of trackListSchema.parse(JSON.parse(listBody))._embedded.tracks
  ) {
    const parsed = trackSchema.safeParse(item);
    if (parsed.success) tracks.push(parsed.data);
    else {log.error(
        `ERROR unexpected track shape: ${errorMessage(parsed.error)}`,
      );}
  }
  return tracks;
}

interface Common {
  store: Store;
  log: Log;
  signal?: AbortSignal;
}

interface Online {
  api: Delphi;
  /** Create share links for tracks never shared (makes them public). */
  allowShare: boolean;
}

/**
 * Exports iski.cc into `store`. With `online` it downloads first (only what
 * is missing); without, it just rebuilds the GPX files from the archive.
 */
export async function runIskiCc(common: Common, online?: Online) {
  const { store, log } = common;
  log.info("== iski.cc");

  let tracks: Track[];
  if (online) {
    const listBody = await online.api.text(
      "GET",
      `${API}/api/tracks_list_v3.json?selected_season=all&lang=en`,
    );
    await store.writeText(`${CC_DIR}/tracks_list.json`, listBody);
    tracks = parseTrackList(listBody, log);
    log.info(`${tracks.length} tracks.`);
    const dl = await download(tracks, { ...common, ...online });
    log.info(
      `Downloaded: ${dl.share} share geometries, ${dl.details} details ` +
        `(${dl.shareFailed} tracks without share geometry, ${dl.failed} errors).`,
    );
  } else {
    const listBody = await store.readText(`${CC_DIR}/tracks_list.json`);
    if (!listBody) {
      throw new Error(`No ${CC_DIR}/tracks_list.json yet; download first.`);
    }
    tracks = parseTrackList(listBody, log);
  }

  const b = await build(tracks, common);
  log.info(
    `Built ${
      b.share + b.details
    } GPX in ${CC_DIR}/gpx: ${b.share} from share geometry, ` +
      `${b.details} from details, ${b.noData} without GPS data. Startdates stored as ` +
      `UTC: ${b.startdateLabels.utc}, as local wall clock: ${b.startdateLabels.local}.`,
  );
  return b;
}
