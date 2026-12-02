import { z } from "zod";
import { ISKI_APP, loginIskiApp } from "./chrome_login.ts";
import { errorMessage, exists, readTextIfExists, saveEnvVars } from "./env.ts";
import { type GeoPoint, toGpx } from "./gpx.ts";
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
 * iski.app ("iSKI Tracks") exporter. Everything is archived verbatim under
 * out/iski.app/:
 *   activities.json            every item of POST /api/activity/list (all pages)
 *   raw/<source_id>.json       GET /api/track/view/<source_id>: stats, events
 *                              (lifts/runs), pictures and geom_wgs_simplified
 *                              ([lon, lat, ele, epoch s], ~2 s while moving)
 *   pictures/<source_id>/<picture id>.<ext>   original photos (public URLs)
 *   gpx/<source_id>.gpx        built from raw/ only
 *
 * Auth is an HttpOnly session cookie, obtained through a Chrome login and kept
 * in .env (ISKI_APP_COOKIE). Point times of 2018 to early 2020 tracks are the
 * local wall clock labelled UTC, like on iski.cc; the GPX builder detects that
 * against the track's started_at_local and converts with the real time zone.
 */

export const APP_DIR = "out/iski.app";

// ------------------------------------------------------------------ client

/** Applies Set-Cookie headers to a cookie jar (name -> value). */
export function applySetCookies(
  jar: Map<string, string>,
  setCookies: string[],
): void {
  for (const header of setCookies) {
    const [pair, ...attrs] = header.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    const expired = attrs.some((a) => {
      const [k, v = ""] = a.split("=").map((s) => s.trim());
      return (/^max-age$/i.test(k) && Number(v) <= 0) ||
        (/^expires$/i.test(k) && Date.parse(v) < Date.now());
    });
    if (expired || value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

export function parseCookieHeader(header: string): Map<string, string> {
  const jar = new Map<string, string>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0) jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
  }
  return jar;
}

/**
 * Session-cookie client for www.iski.app. When there is no session or the API
 * answers 401/403 and whoami confirms the session is gone, `login` provides a
 * fresh cookie (once per run).
 */
export class IskiApp {
  #jar: Map<string, string>;
  #freshThisRun = false;

  constructor(
    cookie: string | undefined,
    private readonly login: (reason: string) => Promise<string>,
  ) {
    this.#jar = parseCookieHeader(cookie ?? "");
  }

  get cookie(): string {
    return [...this.#jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  async #send(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await fetch(`${ISKI_APP}${path}`, {
      method,
      redirect: "manual",
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(this.#jar.size ? { Cookie: this.cookie } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    applySetCookies(this.#jar, res.headers.getSetCookie());
    return res;
  }

  async loggedIn(): Promise<boolean> {
    if (!this.#jar.size) return false;
    const res = await this.#send("GET", "/api/user/whoami");
    const j = await res.json().catch(() => null);
    return !!j?.user;
  }

  async ensureLoggedIn(): Promise<void> {
    if (!(await this.loggedIn())) {
      await this.#renew(
        this.#jar.size
          ? "The stored iski.app session has expired."
          : "No stored iski.app session.",
      );
    }
  }

  /** Response body exactly as received; throws on HTTP errors. */
  async text(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
  ): Promise<string> {
    while (true) {
      const res = await this.#send(method, path, body);
      if (
        (res.status === 401 || res.status === 403) && !this.#freshThisRun &&
        !(await this.loggedIn())
      ) {
        await res.body?.cancel();
        await this.#renew("The iski.app session has expired.");
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`${method} ${path} -> HTTP ${res.status}`);
      }
      return res.text();
    }
  }

  async #renew(reason: string): Promise<void> {
    this.#jar = parseCookieHeader(await this.login(reason));
    this.#freshThisRun = true;
  }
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

async function fetchAllActivities(api: IskiApp) {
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
      if (all.length !== parsed.pagination.total_results) {
        console.warn(
          `Activity list: got ${all.length} of ${parsed.pagination.total_results} announced.`,
        );
      }
      return all;
    }
  }
}

async function downloadPicture(url: string, file: string): Promise<void> {
  const res = await fetch(url);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  await Deno.writeFile(file, new Uint8Array(await res.arrayBuffer()));
}

/** Builds gpx/<id>.gpx from raw/ only. */
async function build(ids: string[]) {
  const views = new Map<string, View["track"]>();
  const labels = new Map<string, { storedAs: StoredAs; mismatchMs: number }>();
  const known: { start: number; storedAs: StoredAs }[] = [];
  for (const id of ids) {
    const raw = await readTextIfExists(`${APP_DIR}/raw/${id}.json`);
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
  for (const [id, track] of views) {
    const coords = track.geom_wgs_simplified?.coordinates ?? [];
    if (!coords.length) {
      tally.noGeometry++;
      console.warn(`${id}: no geometry`);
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
      console.warn(
        `${id}: started_at_local ${track.started_at_local} does not match the points; labelling ${how}`,
      );
    } else if (label.mismatchMs > 15 * 60 * 1000) {
      console.warn(
        `${id}: first point is ${
          Math.round(label.mismatchMs / 60000)
        } min from started_at_local`,
      );
    }
    const built = pointsFromView(track, label.storedAs)!;
    const localDate = new Date(utcToWallClock(built.points[0].time, built.tz))
      .toISOString().slice(0, 10);
    await Deno.writeTextFile(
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
  console.info(
    `Built ${tally.gpx} GPX in ./${APP_DIR}/gpx (${tally.noGeometry} without geometry, ` +
      `${tally.fromNeighbours} labelled from neighbouring tracks).`,
  );
}

export async function exportIskiApp(
  { profileParent, offline }: {
    profileParent: string;
    /** Only rebuild GPX from the archive; no network. */
    offline: boolean;
  },
) {
  console.info("== iski.app");
  for (const d of ["raw", "gpx", "pictures"]) {
    await Deno.mkdir(`${APP_DIR}/${d}`, { recursive: true });
  }

  if (offline) {
    const saved = await readTextIfExists(`${APP_DIR}/activities.json`);
    if (!saved) {
      throw new Error(
        `No ${APP_DIR}/activities.json yet; run without --offline first.`,
      );
    }
    const activities = listPageSchema.shape.activities.parse(JSON.parse(saved));
    await build(
      activities.filter((a) => a.type === "track").map((a) => a.source_id),
    );
    return;
  }

  const api = new IskiApp(Deno.env.get("ISKI_APP_COOKIE"), async (reason) => {
    console.info(
      `${reason} Log in to iSKI in the Chrome window that opens; it closes by itself once you're in.`,
    );
    const cookie = await loginIskiApp({ profileParent });
    await saveEnvVars({ ISKI_APP_COOKIE: cookie });
    console.info("Logged in; session saved to .env.");
    return cookie;
  });

  try {
    await api.ensureLoggedIn();
    const activities = await fetchAllActivities(api);
    await Deno.writeTextFile(
      `${APP_DIR}/activities.json`,
      JSON.stringify(activities, null, 2),
    );
    const tracks = activities.filter((a) => a.type === "track");
    const other = activities.length - tracks.length;
    console.info(
      `${activities.length} activities (${tracks.length} tracks${
        other ? `, ${other} other, kept in activities.json only` : ""
      }).`,
    );

    const dl = { views: 0, pictures: 0, failed: 0 };
    for (const [i, a] of tracks.entries()) {
      const prefix = `[${i + 1}/${tracks.length}] ${a.source_id}`;
      const rawFile = `${APP_DIR}/raw/${a.source_id}.json`;
      try {
        let raw = await readTextIfExists(rawFile);
        if (raw === undefined) {
          raw = await api.text("GET", `/api/track/view/${a.source_id}`);
          JSON.parse(raw);
          await Deno.writeTextFile(rawFile, raw);
          dl.views++;
        }
        const { track } = viewSchema.parse(JSON.parse(raw));
        for (const p of track.pictures ?? []) {
          const ext = new URL(p.original).pathname.split(".").pop() ?? "jpg";
          const dir = `${APP_DIR}/pictures/${a.source_id}`;
          const file = `${dir}/${p.id}.${ext}`;
          if (await exists(file)) continue;
          await Deno.mkdir(dir, { recursive: true });
          await downloadPicture(p.original, file);
          dl.pictures++;
        }
      } catch (e) {
        dl.failed++;
        console.error(`${prefix}: ERROR ${errorMessage(e)}`);
      }
    }
    console.info(
      `Downloaded ${dl.views} track views and ${dl.pictures} pictures (${dl.failed} errors).`,
    );
    await build(tracks.map((a) => a.source_id));
  } finally {
    // Keep the (possibly refreshed) session for the next run.
    if (api.cookie) await saveEnvVars({ ISKI_APP_COOKIE: api.cookie });
  }
}
