import { assertEquals, assertThrows } from "@std/assert";
import { utcOffsetMs } from "./timezone.ts";
import {
  nearestStoredAs,
  parseDetailsTrack,
  pointsFromDetails,
  pointsFromShare,
  trackSchema,
  unwrapDayTimes,
} from "./iski_cc.ts";

const hms = (h: number, m: number, s: number, ms = 0) =>
  ((h * 60 + m) * 60 + s) * 1000 + ms;
const iso = (ms: number) => new Date(ms).toISOString();

// Coordinates of resorts in the user's data
const SERFAUS = { lat: 47.04, lng: 10.6 };
const SOELDEN = { lat: 46.97, lng: 11.0 };
const HINTERTUX = { lat: 47.07, lng: 11.67 };
const JACKSON = { lat: 43.59, lng: -110.83 };
const point = (at: { lat: number; lng: number }, time: number) => ({
  ...at,
  elevation: 2000,
  time,
});

Deno.test("track list entries parse with numeric id and ISO datetime", () => {
  const track = trackSchema.parse({
    id: 6717633,
    startdate: "2025-02-16T08:32:19.218Z",
    resort_name: "Sölden",
    _links: { shared: { href: "https://delphi.iski.cc/tracks/shared/abc" } },
  });
  assertEquals(track.id, "6717633");
});

// ---------------------------------------------------------- share geometry

Deno.test("share: startdate stored as real UTC (Sölden 2025-02-16, CET)", () => {
  const r = pointsFromShare("2025-02-16T08:32:19.218Z", [
    point(SOELDEN, 34342818), // 09:32:22.818 local
    point(SOELDEN, 34345818),
  ]);
  assertEquals(r.tz, "Europe/Vienna");
  assertEquals(r.startdateStoredAs, "utc");
  assertEquals(iso(r.points[0].time), "2025-02-16T08:32:22.818Z");
  assertEquals(iso(r.points[1].time), "2025-02-16T08:32:25.818Z");
});

Deno.test("share: startdate stored as local wall clock (Serfaus 2017-02-28)", () => {
  // iski.cc says 10:42:59Z, but that is the local clock: real start 09:42:59Z
  const r = pointsFromShare("2017-02-28T10:42:59Z", [
    point(SERFAUS, hms(10, 42, 59)),
  ]);
  assertEquals(r.startdateStoredAs, "local");
  assertEquals(iso(r.points[0].time), "2017-02-28T09:42:59.000Z");
});

Deno.test("share: summer time is two hours (Hintertux 2014-08-08, CEST)", () => {
  const r = pointsFromShare("2014-08-08T09:14:02Z", [
    point(HINTERTUX, hms(9, 14, 2)),
  ]);
  assertEquals(r.startdateStoredAs, "local");
  assertEquals(iso(r.points[0].time), "2014-08-08T07:14:02.000Z");
});

Deno.test("share: west of UTC (Jackson Hole 2024-12-12, MST)", () => {
  const r = pointsFromShare("2024-12-12T16:02:29Z", [
    point(JACKSON, hms(9, 2, 4)),
  ]);
  assertEquals(utcOffsetMs(r.points[0].time, r.tz), -7 * 3600_000); // Mountain Time
  assertEquals(r.startdateStoredAs, "utc");
  assertEquals(iso(r.points[0].time), "2024-12-12T16:02:04.000Z");
});

Deno.test("share: tracks running past midnight keep increasing", () => {
  assertEquals(
    unwrapDayTimes([hms(23, 59, 0), hms(23, 59, 59), hms(0, 0, 1)]),
    [
      hms(23, 59, 0),
      hms(23, 59, 59),
      hms(24, 0, 1),
    ],
  );
  const r = pointsFromShare("2026-04-25T06:28:00Z", [
    point(SOELDEN, hms(8, 28, 0)),
    point(SOELDEN, hms(23, 59, 59)),
    point(SOELDEN, hms(0, 0, 1)),
  ]);
  assertEquals(iso(r.points[2].time), "2026-04-25T22:00:01.000Z");
});

// ----------------------------------------------------------------- details

Deno.test("details: epoch seconds with fraction, or milliseconds", () => {
  const [a, b] = parseDetailsTrack(
    "10.2883,47.00985,1357,1795936757.928,0 10.29,47.01,1360,1795936780928",
  );
  assertEquals(a, { lat: 47.00985, lng: 10.2883, ele: 1357, t: 1795936757928 });
  assertEquals(b.t, 1795936780928);
  assertThrows(() => parseDetailsTrack("10.2,abc,1357,1795936757"));
});

const detailsAt = (at: { lat: number; lng: number }, isoTime: string) => [
  { ...at, ele: 2000, t: Date.parse(isoTime) },
];

Deno.test("details: 2013-2017 era, startdate local but details real UTC", () => {
  const r = pointsFromDetails(
    "2015-02-24T11:43:03Z",
    detailsAt(SERFAUS, "2015-02-24T10:43:04Z"),
    "local",
  );
  assertEquals(r.detailsStoredAs, "utc");
  assertEquals(iso(r.points[0].time), "2015-02-24T10:43:04.000Z");
});

Deno.test("details: 2018-2020 era, both stored as local wall clock", () => {
  const r = pointsFromDetails(
    "2019-03-22T09:43:35Z",
    detailsAt(SERFAUS, "2019-03-22T09:43:45Z"),
    "local",
  );
  assertEquals(r.detailsStoredAs, "local");
  assertEquals(iso(r.points[0].time), "2019-03-22T08:43:45.000Z");
});

Deno.test("details: from late 2020 on, both real UTC", () => {
  const r = pointsFromDetails(
    "2021-02-20T09:42:15Z",
    detailsAt(SERFAUS, "2021-02-20T09:42:22Z"),
    "utc",
  );
  assertEquals(r.detailsStoredAs, "utc");
  assertEquals(iso(r.points[0].time), "2021-02-20T09:42:22.000Z");
});

Deno.test("nearestStoredAs picks the labelling of the closest known track", () => {
  const known = [
    { start: Date.parse("2019-01-20T10:00:00Z"), storedAs: "local" as const },
    { start: Date.parse("2020-10-22T10:00:00Z"), storedAs: "utc" as const },
  ];
  assertEquals(
    nearestStoredAs(Date.parse("2019-01-27T10:00:00Z"), known),
    "local",
  );
  assertEquals(
    nearestStoredAs(Date.parse("2020-11-02T10:00:00Z"), known),
    "utc",
  );
  assertEquals(nearestStoredAs(0, []), undefined);
});

// DST switch days: "ms since midnight" was a clock reading in 2013 but elapsed
// time in 2021 (real tracks; details epochs confirm both).
const ISCHGL = { lat: 46.97, lng: 10.29 };

Deno.test("share: DST day 2013-03-31 counts the clock reading (Ischgl)", () => {
  // startdate is the local clock; details say the real start was ~10:32Z
  const r = pointsFromShare("2013-03-31T12:31:39Z", [
    point(ISCHGL, hms(12, 31, 39)),
  ]);
  assertEquals([r.startdateStoredAs, r.shareClock], ["local", "wall"]);
  assertEquals(iso(r.points[0].time), "2013-03-31T10:31:39.000Z");
});

Deno.test("share: DST day 2021-03-28 counts elapsed time since midnight (Sölden)", () => {
  // startdate is real UTC; 9:53:22 after midnight CET is 08:53:22Z
  const r = pointsFromShare("2021-03-28T08:53:19Z", [
    point(SOELDEN, hms(9, 53, 22)),
  ]);
  assertEquals([r.startdateStoredAs, r.shareClock], ["utc", "elapsed"]);
  assertEquals(iso(r.points[0].time), "2021-03-28T08:53:22.000Z");
});

Deno.test("runIskiCc rebuilds GPX from an archive in any Store", async () => {
  const { MemoryStore } = await import("./io.ts");
  const { runIskiCc } = await import("./iski_cc.ts");
  const store = new MemoryStore();
  const quiet = { info() {}, warn() {}, error() {} };
  await store.writeText(
    "iski.cc/tracks_list.json",
    JSON.stringify({
      _embedded: {
        tracks: [{
          id: 2515434,
          startdate: "2017-02-28T10:42:59Z",
          resort_name: "Serfaus-Fiss-Ladis",
          _links: {
            shared: { href: "https://delphi.iski.cc/tracks/shared/x" },
          },
        }],
      },
    }),
  );
  await store.writeText(
    "iski.cc/raw/2515434.share.json",
    JSON.stringify({ path: [point(SERFAUS, hms(10, 42, 59))] }),
  );
  const r = await runIskiCc({ store, log: quiet });
  assertEquals(r.share, 1);
  const gpx = await store.readText("iski.cc/gpx/2515434.gpx");
  assertEquals(gpx?.includes("<time>2017-02-28T09:42:59.000Z</time>"), true);
});
