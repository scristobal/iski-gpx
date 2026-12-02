import { assertEquals, assertRejects } from "@std/assert";
import { utcOffsetMs } from "./timezone.ts";
import { pointsFromView, viewLabel } from "./iski_app.ts";
import {
  applySetCookies,
  IskiApp,
  parseCookieHeader,
} from "./iski_app_session.ts";

const track = (startedAtLocal: string, coords: number[][]) => ({
  id: "1",
  location: "Test",
  started_at_local: startedAtLocal,
  geom_wgs_simplified: { coordinates: coords },
});
const epoch = (isoTime: string) => Date.parse(isoTime) / 1000;
const iso = (ms: number) => new Date(ms).toISOString();

// ------------------------------------------------------------- timestamps

Deno.test("view: point times stored as real UTC (Serfaus 2021-02-20)", () => {
  const t = track("2021-02-20T10:42:15Z", [
    [10.6, 47.04, 1400, epoch("2021-02-20T09:42:22Z")],
  ]);
  assertEquals(viewLabel(t)?.storedAs, "utc");
  assertEquals(
    iso(pointsFromView(t, "utc")!.points[0].time),
    "2021-02-20T09:42:22.000Z",
  );
});

Deno.test("view: 2018-2020 point times stored as local wall clock (Rangger Köpfl 2019-01-24)", () => {
  const t = track("2019-01-24T13:26:22Z", [
    [11.25, 47.25, 1000, epoch("2019-01-24T13:26:23Z")],
    [11.25, 47.25, 1000, epoch("2019-01-24T13:26:25Z")],
  ]);
  assertEquals(viewLabel(t)?.storedAs, "local");
  const r = pointsFromView(t, "local")!;
  assertEquals(iso(r.points[0].time), "2019-01-24T12:26:23.000Z");
  assertEquals(iso(r.points[1].time), "2019-01-24T12:26:25.000Z");
});

Deno.test("view: DST day whose started_at_local uses the offset at midnight (Sölden 2021-03-28)", () => {
  // real start 08:53Z = 10:53 CEST, but started_at_local says 09:53 (UTC+1)
  const label = viewLabel(track("2021-03-28T09:53:19Z", [
    [11.0, 46.97, 1400, epoch("2021-03-28T08:53:44Z")],
  ]));
  assertEquals(label?.storedAs, "utc");
  assertEquals(label!.mismatchMs < 60_000, true);
});

Deno.test("view: started_at_local from another day is ignored (Hinterstoder)", () => {
  // points recorded 2016-03-20, start fields copied from a 2016-01-01 track
  assertEquals(
    viewLabel(track("2016-01-01T09:44:58Z", [
      [14.15, 47.69, 1400, epoch("2016-03-20T08:45:03Z")],
    ])),
    undefined,
  );
});

Deno.test("view: west of UTC (Jackson Hole 2024-12-12)", () => {
  const t = track("2024-12-12T09:02:29Z", [
    [-110.83, 43.59, 1924, epoch("2024-12-12T16:02:30Z")],
  ]);
  assertEquals(viewLabel(t)?.storedAs, "utc");
  const r = pointsFromView(t, "utc")!;
  assertEquals(utcOffsetMs(r.points[0].time, r.tz), -7 * 3600_000); // Mountain Time
});

Deno.test("view: no geometry", () => {
  const t = track("2024-12-12T09:02:29Z", []);
  assertEquals(viewLabel(t), undefined);
  assertEquals(pointsFromView(t, "utc"), undefined);
});

// ---------------------------------------------------------------- cookies

Deno.test("Set-Cookie updates, replaces and expires jar entries", () => {
  const jar = parseCookieHeader("SESSID_www=old; other=1");
  applySetCookies(jar, [
    "SESSID_www=new; expires=Wed, 02 Dec 2099 07:53:26 GMT; Max-Age=1800; path=/; secure; httponly",
    "other=deleted; Max-Age=0; path=/",
    "REMEMBERME=abc; path=/",
  ]);
  assertEquals([...jar], [["SESSID_www", "new"], ["REMEMBERME", "abc"]]);
});

// ---------------------------------------------------------- session renewal

/** Scripted fetch: whoami answers per `loggedInCookie`, other paths per `statuses`. */
function withFetch(
  loggedInCookie: string,
  statuses: number[],
  fn: (cookiesSeen: string[]) => Promise<void>,
): () => Promise<void> {
  return async () => {
    const original = globalThis.fetch;
    const cookiesSeen: string[] = [];
    globalThis.fetch = ((url: string, init: RequestInit) => {
      const cookie = (init.headers as Record<string, string>).Cookie ?? "";
      if (url.endsWith("/api/user/whoami")) {
        const user = cookie === loggedInCookie ? { id: 1 } : null;
        return Promise.resolve(new Response(JSON.stringify({ user })));
      }
      cookiesSeen.push(cookie);
      const status = statuses.shift() ?? 500;
      return Promise.resolve(
        new Response(status === 200 ? '{"ok":true}' : "no", { status }),
      );
    }) as typeof fetch;
    try {
      await fn(cookiesSeen);
    } finally {
      globalThis.fetch = original;
    }
  };
}

const fakeLogin = (cookie: string) => {
  const reasons: string[] = [];
  return {
    reasons,
    login: (r: string) => (reasons.push(r), Promise.resolve(cookie)),
  };
};

Deno.test(
  "valid stored session: no login",
  withFetch("s=good", [200], async (seen) => {
    const { reasons, login } = fakeLogin("s=fresh");
    const api = new IskiApp("s=good", login);
    await api.ensureLoggedIn();
    assertEquals(await api.text("GET", "/api/track/view/1"), '{"ok":true}');
    assertEquals(seen, ["s=good"]);
    assertEquals(reasons, []);
  }),
);

Deno.test(
  "expired stored session: logs in before the first request",
  withFetch("s=fresh", [200], async (seen) => {
    const { reasons, login } = fakeLogin("s=fresh");
    const api = new IskiApp("s=stale", login);
    await api.ensureLoggedIn();
    await api.text("GET", "/api/track/view/1");
    assertEquals(seen, ["s=fresh"]);
    assertEquals(reasons.length, 1);
  }),
);

Deno.test(
  "403 for a track while logged in is an error, not a login",
  withFetch("s=good", [403], async () => {
    const { reasons, login } = fakeLogin("s=fresh");
    const api = new IskiApp("s=good", login);
    await assertRejects(
      () => api.text("GET", "/api/track/view/1"),
      Error,
      "HTTP 403",
    );
    assertEquals(reasons, []);
  }),
);

Deno.test(
  "session lost mid-run: one login, then retry",
  withFetch("s=fresh", [401, 200], async (seen) => {
    const { reasons, login } = fakeLogin("s=fresh");
    const api = new IskiApp("s=was-good", login);
    await api.text("POST", "/api/activity/list", { page: 1 });
    assertEquals(seen, ["s=was-good", "s=fresh"]);
    assertEquals(reasons.length, 1);
  }),
);

Deno.test("runIskiApp rebuilds GPX from an archive in any Store", async () => {
  const { MemoryStore } = await import("./io.ts");
  const { runIskiApp } = await import("./iski_app.ts");
  const store = new MemoryStore();
  const quiet = { info() {}, warn() {}, error() {} };
  await store.writeText(
    "iski.app/activities.json",
    JSON.stringify([{ type: "track", source_id: "2203928" }]),
  );
  await store.writeText(
    "iski.app/raw/2203928.json",
    JSON.stringify({
      track: track("2019-01-24T13:26:22Z", [
        [11.25, 47.25, 1000, epoch("2019-01-24T13:26:23Z")],
      ]),
    }),
  );
  await runIskiApp({ store, log: quiet });
  const gpx = await store.readText("iski.app/gpx/2203928.gpx");
  assertEquals(gpx?.includes("<time>2019-01-24T12:26:23.000Z</time>"), true);
});
