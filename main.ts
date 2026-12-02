import { BaseBuilder, buildGPX } from "gpx-builder";
import { z } from "zod";
import { loginWithChrome } from "./chrome_login.ts";
import { Delphi, saveToken, tokenFromEnv } from "./delphi.ts";

/**
 * Exports every iSKI track of the logged-in user to GPX, one file per track
 * (duplicates included), plus the raw track list as `tracks_list.json`.
 * Re-runs keep high-res files and retry share geometry for low-res ones.
 *
 * Auth: the OAuth token pair is read from .env; if it is missing or the API
 * rejects it, Chrome opens for a login and the new pair is written to .env
 * (see delphi.ts and chrome_login.ts).
 *
 * Track list (OAuth-signed, see oauth.ts):
 *   GET https://delphi.iski.cc/api/tracks_list_v3.json?selected_season=all&lang=en
 *   -> _embedded.tracks[]: { id: number, startdate: ISO datetime (UTC), resort_name,
 *                            _links: { shared?: { href }, share?: { href }, ... } }
 *
 * Geometry, best source first:
 *  1. Share geometry, ~3 s resolution, no auth needed:
 *     GET https://share.iski.cc/shares/share_iski_analytics/tracks/<share-id>/geometry.json
 *     -> { path: [{ lat, lng, elevation, time }] }, time = ms since LOCAL midnight.
 *     <share-id> is the last path segment of `_links.shared.href`. Tracks that were
 *     never shared get one via an OAuth-signed POST to `_links.share.href`, which
 *     creates a public share link for that track (disable with --no-share).
 *  2. Track details, ~20-30 s resolution (OAuth-signed):
 *     GET https://delphi.iski.cc/api/tracks/<id>/details?lang=en
 *     -> { track: "<lng>,<lat>,<ele m>,<epoch seconds>,<segment> <lng>,..." }
 */

const API = "https://delphi.iski.cc";
const SHARE = "https://share.iski.cc";
const OUT_DIR = "out";
const ENV_FILE = ".env";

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

const geometrySchema = z.object({
  path: z.array(z.object({
    lat: z.number(),
    lng: z.number(),
    elevation: z.number(),
    time: z.number(),
  })).min(1),
});

const detailsSchema = z.object({ track: z.string().min(1) });

// ------------------------------------------------------- point conversion

export interface GeoPoint {
  lat: number;
  lng: number;
  ele: number;
  time: Date;
}

const QUARTER_HOUR_MS = 15 * 60 * 1000;

/**
 * Share geometry times are ms since local midnight. The track's start date is
 * UTC, so `startdate - first point` is local midnight expressed in UTC, give or
 * take the few seconds between pressing start and the first fix. Every time
 * zone offset is a multiple of 15 minutes, so rounding removes that slack.
 */
export function fromShareGeometry(
  startdate: string,
  path: z.infer<typeof geometrySchema>["path"],
): GeoPoint[] {
  const start = Date.parse(startdate);
  const localMidnight = Math.round((start - path[0].time) / QUARTER_HOUR_MS) *
    QUARTER_HOUR_MS;

  const drift = Math.abs(localMidnight + path[0].time - start);
  if (drift > 5 * 60 * 1000) {
    console.warn(
      `  first point is ${
        Math.round(drift / 1000)
      } s away from the start date; timestamps may be off.`,
    );
  }

  return path.map((p) => ({
    lat: p.lat,
    lng: p.lng,
    ele: p.elevation,
    time: new Date(localMidnight + p.time),
  }));
}

/** Details points are "<lng>,<lat>,<ele>,<epoch>,<segment>" separated by spaces. */
export function fromDetailsTrack(track: string): GeoPoint[] {
  return track.trim().split(/\s+/).map((raw) => {
    const [lng, lat, ele, t] = raw.split(",").map(Number);
    if (![lng, lat, ele, t].every(Number.isFinite)) {
      throw new Error(`unparseable point "${raw}"`);
    }
    // Epoch seconds today (~1.8e9); accept milliseconds (~1.8e12) just in case.
    const ms = t > 1e11 ? t : t * 1000;
    return { lat, lng, ele, time: new Date(ms) };
  });
}

// ------------------------------------------------------------------- HTTP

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

async function fetchShareGeometry(
  track: Track,
  api: Delphi,
  allowCreate: boolean,
): Promise<GeoPoint[]> {
  const shareId = await getShareId(track, api, allowCreate);
  const res = await fetch(
    `${SHARE}/shares/share_iski_analytics/tracks/${shareId}/geometry.json?lang=en`,
  );
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`share geometry -> HTTP ${res.status}`);
  }
  const { path } = geometrySchema.parse(await res.json());
  return fromShareGeometry(track.startdate, path);
}

async function fetchDetails(track: Track, api: Delphi): Promise<GeoPoint[]> {
  const { track: raw } = detailsSchema.parse(
    await api.request("GET", `${API}/api/tracks/${track.id}/details?lang=en`),
  );
  return fromDetailsTrack(raw);
}

// -------------------------------------------------------------------- GPX

type Source = "share" | "details";

/** Written into each GPX; also tells a later run which source a file came from. */
export function sourceTag(trackId: string, source: Source): string {
  return `iSKI track ${trackId} (${source})`;
}

export function toGpx(
  track: Track,
  points: GeoPoint[],
  source: Source,
): string {
  const { Metadata, Point, Segment, Track: GpxTrack } = BaseBuilder.MODELS;
  const name = `${track.resort_name ?? "Unknown resort"} ${
    track.startdate.slice(0, 10)
  }`;
  const src = sourceTag(track.id, source);

  const gpx = new BaseBuilder()
    .setMetadata(
      new Metadata({ name, desc: src, time: new Date(track.startdate) }),
    )
    .setTracks([
      new GpxTrack(
        [
          new Segment(
            points.map((p) =>
              new Point(p.lat, p.lng, { ele: p.ele, time: p.time })
            ),
          ),
        ],
        { name, src },
      ),
    ]);

  return buildGPX(gpx.toObject());
}

// ------------------------------------------------------------------- main

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) {
    throw new Error(`${name} is not set (see README, put it in .env).`);
  }
  return value;
}

async function readTextIfExists(path: string): Promise<string | undefined> {
  try {
    return await Deno.readTextFile(path);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return undefined;
    throw e;
  }
}

if (import.meta.main) {
  const allowShare = !Deno.args.includes("--no-share");
  const consumer = {
    consumerKey: requireEnv("ISKI_CONSUMER_KEY"),
    consumerSecret: requireEnv("ISKI_CONSUMER_SECRET"),
  };

  await Deno.mkdir(OUT_DIR, { recursive: true });

  const api = new Delphi(consumer, tokenFromEnv(), async (reason) => {
    console.info(
      `${reason} Log in to iSKI in the Chrome window that opens; it closes by itself once you're in.`,
    );
    const token = await loginWithChrome({ profileParent: OUT_DIR });
    await saveToken(ENV_FILE, token);
    console.info(`Logged in; token saved to ${ENV_FILE}.`);
    return token;
  });

  const list = await api.request(
    "GET",
    `${API}/api/tracks_list_v3.json?selected_season=all&lang=en`,
  );
  await Deno.writeTextFile(
    `${OUT_DIR}/tracks_list.json`,
    JSON.stringify(list, null, 2),
  );

  const items = trackListSchema.parse(list)._embedded.tracks;
  const total = items.length;
  const tally = {
    share: 0,
    details: 0,
    upgraded: 0,
    upToDate: 0,
    keptLowRes: 0,
    failed: 0,
  };

  for (const [i, item] of items.entries()) {
    const prefix = `[${i + 1}/${total}]`;
    const parsed = trackSchema.safeParse(item);
    if (!parsed.success) {
      console.error(
        `${prefix} ERROR unexpected track shape: ${parsed.error.message}`,
      );
      tally.failed++;
      continue;
    }

    const track = parsed.data;
    const file = `${OUT_DIR}/track_${track.id}.gpx`;
    const label = `${track.id} ${track.startdate.slice(0, 10)} ${
      track.resort_name ?? "?"
    }`;

    // A high-res file is final; a low-res one gets another shot at share geometry.
    const existing = await readTextIfExists(file);
    if (existing?.includes(sourceTag(track.id, "share"))) {
      tally.upToDate++;
      continue;
    }

    try {
      let points: GeoPoint[];
      let source: Source;
      try {
        points = await fetchShareGeometry(track, api, allowShare);
        source = "share";
      } catch (e) {
        if (existing !== undefined) {
          tally.keptLowRes++;
          console.info(
            `${prefix} ${label}: keeping low-res file (share geometry: ${
              errorMessage(e)
            })`,
          );
          continue;
        }
        console.warn(
          `${prefix} ${label}: share geometry unavailable (${
            errorMessage(e)
          }), using details.`,
        );
        points = await fetchDetails(track, api);
        source = "details";
      }

      await Deno.writeTextFile(file, toGpx(track, points, source));
      if (existing !== undefined) tally.upgraded++;
      else tally[source]++;
      console.info(
        `${prefix} ${label}: ${points.length} points from ${source}${
          existing !== undefined ? " (upgraded from low-res)" : ""
        }`,
      );
    } catch (e) {
      tally.failed++;
      console.error(`${prefix} ERROR ${label}: ${errorMessage(e)}`);
    }
  }

  console.info(
    `Done: ${tally.share} new high-res (share), ${tally.details} new low-res (details), ` +
      `${tally.upgraded} upgraded to high-res, ${tally.upToDate} already high-res, ` +
      `${tally.keptLowRes} kept low-res, ${tally.failed} failed. Output in ./${OUT_DIR}/`,
  );
}
