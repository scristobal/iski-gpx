import { z } from "zod";
import { type GeoPoint, toGpx } from "./gpx.ts";
import { errorMessage, getBytes, type Log, type Store } from "./io.ts";
import {
  nearestStoredAs,
  startOfDay,
  type StoredAs,
  timeZoneAt,
  utcOffsetMs,
  utcToWallClock,
  wallClockSeriesToUtc,
  wallClockToUtc,
} from "./timezone.ts";

/**
 * iski.app ("iSKI Tracks") exporter. Platform-neutral: the API client,
 * storage and logging are injected (CLI and extension). Archived verbatim
 * under iski.app/:
 *   activities.json            every item of POST /api/activity/list (all pages)
 *   raw/<source_id>.json       GET /api/track/view/<source_id>: stats, events
 *                              (lifts/runs), pictures and geom_wgs_simplified
 *                              ([lon, lat, ele, epoch s], ~2 s while moving)
 *   pictures/<source_id>/<picture id>.<ext>   original photos (public URLs)
 *   gpx/<source_id>.gpx        built from raw/ only
 *
 * Point times of 2018 to early 2020 tracks are the local wall clock labelled
 * UTC, like on iski.cc; the GPX builder detects that against the track's
 * started_at_local and converts with the real time zone.
 */

export const APP_DIR = "iski.app";

/** What the exporter needs from www.iski.app: a logged-in request. */
export interface AppApi {
  /** Response body exactly as received; throws on HTTP errors. */
  text(method: "GET" | "POST", path: string, body?: unknown): Promise<string>;
}

// ---------------------------------------------------------------- schemas

const listPageSchema = z.object({
  activities: z.array(
    z.object({ type: z.string(), source_id: z.coerce.string() }).passthrough(),
  ),
  pagination: z.object({ total_pages: z.number(), total_results: z.number() }),
});

const pictureSchema = z.object({
  id: z.coerce.string(),
  original: z.string().url(),
}).passthrough();

const viewSchema = z.object({
  track: z.object({
    id: z.coerce.string(),
    location: z.string().nullish(),
    started_at_local: z.string().nullish(),
    geom_wgs_simplified: z.object({
      coordinates: z.array(z.array(z.number()).min(4)),
    }).nullish(),
    pictures: z.array(pictureSchema).nullish(),
  }),
});

export type View = z.infer<typeof viewSchema>;

// ------------------------------------------------------------- timestamps

/** started_at_local further than this from the points belongs to another recording. */
const UNRELATED_MS = 3 * 60 * 60 * 1000;

/**
 * Point epochs in geom_wgs_simplified are real UTC except for 2018 to early
 * 2020, when they are the local wall clock. started_at_local (a wall-clock
 * reading; on DST days sometimes UTC + the offset at local midnight) tells
 * which reading of the first point is right. Returns undefined when there is
 * no geometry, or when started_at_local belongs to a different recording
 * (seen for a few tracks whose start fields come from another day).
 */
export function viewLabel(track: View["track"]) {
  const coords = track.geom_wgs_simplified?.coordinates ?? [];
  const wallStart = Date.parse(track.started_at_local ?? "");
  if (!coords.length || !Number.isFinite(wallStart)) return undefined;
  const tz = timeZoneAt(coords[0][1], coords[0][0]);
  const t0 = coords[0][3] * 1000;

  const wall = utcToWallClock(t0, tz);
  const midnightOffset = utcOffsetMs(wallClockToUtc(startOfDay(wall), tz), tz);
  const errUtc = Math.min(
    Math.abs(wall - wallStart),
    Math.abs(t0 + midnightOffset - wallStart),
  );
  const errLocal = Math.abs(t0 - wallStart);
  const mismatchMs = Math.min(errUtc, errLocal);
  if (mismatchMs > UNRELATED_MS) return undefined;
  return {
    storedAs: (errUtc <= errLocal ? "utc" : "local") as StoredAs,
    mismatchMs,
  };
}

/** GPX points from geom_wgs_simplified, given how its epochs are labelled. */
export function pointsFromView(track: View["track"], storedAs: StoredAs) {
  const coords = track.geom_wgs_simplified?.coordinates ?? [];
  if (!coords.length) return undefined;
  const tz = timeZoneAt(coords[0][1], coords[0][0]);
  const t = coords.map((c) => c[3] * 1000);
  const times = storedAs === "utc" ? t : wallClockSeriesToUtc(t, tz);
  const points: GeoPoint[] = coords.map(([lng, lat, ele], i) => ({
    lat,
    lng,
    ele,
    time: times[i],
  }));
  return { points, tz };
}

// ------------------------------------------------------------------- main

interface Common {
  store: Store;
  log: Log;
  signal?: AbortSignal;
}

async function fetchAllActivities(api: AppApi) {
  const all: z.infer<typeof listPageSchema>["activities"] = [];
  for (let page = 1;; page++) {
    const body = await api.text("POST", "/api/activity/list", {
      page,
      per_page: 100,
      search: "",
      sort_by: "date",
      sort_order: "DESC",
    });
    const parsed = listPageSchema.parse(JSON.parse(body));
    all.push(...parsed.activities);
    if (page >= parsed.pagination.total_pages) {
      return { all, announced: parsed.pagination.total_results };
    }
  }
}

async function download(
  ids: string[],
  api: AppApi,
  { store, log, signal }: Common,
) {
  const dl = { views: 0, pictures: 0, failed: 0 };
  for (const [i, id] of ids.entries()) {
    signal?.throwIfAborted();
    log.progress?.("iski.app download", i, ids.length);
    const rawFile = `${APP_DIR}/raw/${id}.json`;
    try {
      let raw = await store.readText(rawFile);
      if (raw === undefined) {
        raw = await api.text("GET", `/api/track/view/${id}`);
        JSON.parse(raw);
        await store.writeText(rawFile, raw);
        dl.views++;
      }
      const { track } = viewSchema.parse(JSON.parse(raw));
      for (const p of track.pictures ?? []) {
        const ext = new URL(p.original).pathname.split(".").pop() ?? "jpg";
        const file = `${APP_DIR}/pictures/${id}/${p.id}.${ext}`;
        if (await store.exists(file)) continue;
        await store.writeBytes(file, await getBytes(p.original));
        dl.pictures++;
      }
    } catch (e) {
      dl.failed++;
      log.error(`[${i + 1}/${ids.length}] ${id}: ERROR ${errorMessage(e)}`);
    }
  }
  log.progress?.("iski.app download", ids.length, ids.length);
  return dl;
}

/** Builds gpx/<id>.gpx from raw/ only. */
async function build(ids: string[], { store, log, signal }: Common) {
  const views = new Map<string, View["track"]>();
  const labels = new Map<string, { storedAs: StoredAs; mismatchMs: number }>();
  const known: { start: number; storedAs: StoredAs }[] = [];
  for (const id of ids) {
    signal?.throwIfAborted();
    const raw = await store.readText(`${APP_DIR}/raw/${id}.json`);
    if (!raw) continue;
    const { track } = viewSchema.parse(JSON.parse(raw));
    views.set(id, track);
    const label = viewLabel(track);
    if (!label) continue;
    labels.set(id, label);
    known.push({
      start: track.geom_wgs_simplified!.coordinates[0][3] * 1000,
      storedAs: label.storedAs,
    });
  }

  const tally = { gpx: 0, noGeometry: 0, fromNeighbours: 0 };
  let done = 0;
  for (const [id, track] of views) {
    signal?.throwIfAborted();
    log.progress?.("iski.app GPX", done++, views.size);
    const coords = track.geom_wgs_simplified?.coordinates ?? [];
    if (!coords.length) {
      tally.noGeometry++;
      log.warn(`${id}: no geometry`);
      continue;
    }
    let label = labels.get(id);
    let how = "checked against started_at_local";
    if (!label) {
      // started_at_local is missing or describes another recording
      label = {
        storedAs: nearestStoredAs(coords[0][3] * 1000, known) ?? "utc",
        mismatchMs: NaN,
      };
      how =
        "from neighbouring tracks (started_at_local belongs to another day)";
      tally.fromNeighbours++;
      log.warn(
        `${id}: started_at_local ${track.started_at_local} does not match the points; labelling ${how}`,
      );
    } else if (label.mismatchMs > 15 * 60 * 1000) {
      log.warn(
        `${id}: first point is ${
          Math.round(label.mismatchMs / 60000)
        } min from started_at_local`,
      );
    }
    const built = pointsFromView(track, label.storedAs)!;
    const localDate = new Date(utcToWallClock(built.points[0].time, built.tz))
      .toISOString().slice(0, 10);
    await store.writeText(
      `${APP_DIR}/gpx/${id}.gpx`,
      toGpx(built.points, {
        name: `${track.location ?? "Unknown resort"} ${localDate}`,
        desc:
          `iski.app track ${id} (stat ${track.id}) · geometry: iski.app geom_wgs_simplified · ` +
          `time zone ${built.tz} · point times were stored as ${
            label.storedAs === "utc" ? "UTC" : "local wall clock labelled UTC"
          } (${how})`,
      }),
    );
    tally.gpx++;
  }
  log.info(
    `Built ${tally.gpx} GPX in ${APP_DIR}/gpx (${tally.noGeometry} without geometry, ` +
      `${tally.fromNeighbours} labelled from neighbouring tracks).`,
  );
}

/**
 * Exports iski.app into `store`. With `api` it downloads first (only what is
 * missing); without, it just rebuilds the GPX files from the archive.
 */
export async function runIskiApp(common: Common, api?: AppApi) {
  const { store, log } = common;
  log.info("== iski.app");

  let activities: z.infer<typeof listPageSchema>["activities"];
  if (api) {
    const { all, announced } = await fetchAllActivities(api);
    if (all.length !== announced) {
      log.warn(`Activity list: got ${all.length} of ${announced} announced.`);
    }
    activities = all;
    await store.writeText(
      `${APP_DIR}/activities.json`,
      JSON.stringify(activities, null, 2),
    );
  } else {
    const saved = await store.readText(`${APP_DIR}/activities.json`);
    if (!saved) {
      throw new Error(`No ${APP_DIR}/activities.json yet; download first.`);
    }
    activities = listPageSchema.shape.activities.parse(JSON.parse(saved));
  }

  const ids = activities.filter((a) => a.type === "track").map((a) =>
    a.source_id
  );
  const other = activities.length - ids.length;
  log.info(
    `${activities.length} activities (${ids.length} tracks${
      other ? `, ${other} other, kept in activities.json only` : ""
    }).`,
  );
  if (api) {
    const dl = await download(ids, api, common);
    log.info(
      `Downloaded ${dl.views} track views and ${dl.pictures} pictures (${dl.failed} errors).`,
    );
  }
  await build(ids, common);
}
