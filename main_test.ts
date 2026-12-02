import { assertEquals, assertMatch, assertThrows } from "@std/assert";
import {
  fromDetailsTrack,
  fromShareGeometry,
  toGpx,
  trackSchema,
} from "./main.ts";

Deno.test("track list entries parse with numeric id and ISO datetime", () => {
  const track = trackSchema.parse({
    id: 6717633,
    startdate: "2025-02-16T08:32:19.218Z",
    resort_name: "Sölden",
    geometry_processed: true,
    _links: { shared: { href: "https://delphi.iski.cc/tracks/shared/abc123" } },
  });
  assertEquals(track.id, "6717633");
  assertEquals(track.resort_name, "Sölden");
});

Deno.test("track without resort name still parses", () => {
  const track = trackSchema.parse({
    id: 1,
    startdate: "2026-04-25T07:00:00.000Z",
    _links: {
      share: { href: "https://delphi.iski.cc/api/tracks/1/share.json" },
    },
  });
  assertEquals(track.resort_name, undefined);
});

Deno.test("share geometry: ms since local midnight -> UTC (CET, real Sölden track)", () => {
  // 2025-02-16 Sölden: startdate from the list, first geometry point from share.iski.cc
  const points = fromShareGeometry("2025-02-16T08:32:19.218Z", [
    { lat: 46.97, lng: 11.0, elevation: 1370, time: 34342818 }, // 09:32:22.818 local
    { lat: 46.97, lng: 11.0, elevation: 1372, time: 34345818 },
  ]);
  assertEquals(points[0].time.toISOString(), "2025-02-16T08:32:22.818Z");
  assertEquals(points[1].time.toISOString(), "2025-02-16T08:32:25.818Z");
});

Deno.test("share geometry: works west of UTC (MST, UTC-7)", () => {
  const local = (h: number, m: number, s: number) =>
    ((h * 60 + m) * 60 + s) * 1000;
  const points = fromShareGeometry("2024-12-11T16:05:00.000Z", [
    { lat: 43.59, lng: -110.83, elevation: 1924, time: local(9, 5, 3) },
  ]);
  assertEquals(points[0].time.toISOString(), "2024-12-11T16:05:03.000Z");
});

Deno.test("details track: epoch seconds with fraction", () => {
  const points = fromDetailsTrack(
    "10.2883,47.00985,1357,1795936757.928,0 10.29,47.01,1360,1795936780.5,2 ",
  );
  assertEquals(points.length, 2);
  assertEquals(points[0], {
    lat: 47.00985,
    lng: 10.2883,
    ele: 1357,
    time: new Date(1795936757928),
  });
  assertEquals(
    points[1].time.toISOString(),
    new Date(1795936780500).toISOString(),
  );
});

Deno.test("details track: epoch milliseconds are accepted too", () => {
  const [p] = fromDetailsTrack("10.2883,47.00985,1357,1795936757928");
  assertEquals(p.time, new Date(1795936757928));
});

Deno.test("details track: garbage is rejected", () => {
  assertThrows(() => fromDetailsTrack("10.2,abc,1357,1795936757"));
});

Deno.test("GPX contains named track with timestamped points", () => {
  const track = trackSchema.parse({
    id: 7647543,
    startdate: "2026-11-29T07:19:18.646Z",
    resort_name: "Ischgl - Silvretta Arena",
    _links: {},
  });
  const gpx = toGpx(
    track,
    fromDetailsTrack("10.2883,47.00985,1357,1795936757.928,0"),
    "details",
  );
  assertMatch(gpx, /<name>Ischgl - Silvretta Arena 2026-11-29<\/name>/);
  assertMatch(gpx, /<trkpt lat="47.00985" lon="10.2883">/);
  assertMatch(gpx, /<ele>1357<\/ele>/);
  assertMatch(gpx, /<time>2026-11-29T07:19:17.928Z<\/time>/);
  assertMatch(gpx, /iSKI track 7647543 \(details\)/);
});
