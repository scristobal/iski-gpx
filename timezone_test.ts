import { assertEquals } from "@std/assert";
import {
  timeZoneAt,
  utcOffsetMs,
  wallClockSeriesToUtc,
  wallClockToUtc,
} from "./timezone.ts";
import { toGpx } from "./gpx.ts";

const H = 3600_000;

Deno.test("time zones of resorts in the data", () => {
  assertEquals(timeZoneAt(46.97, 10.29), "Europe/Vienna"); // Ischgl
  assertEquals(timeZoneAt(46.02, 7.75), "Europe/Zurich"); // Zermatt
  assertEquals(timeZoneAt(45.92, 6.87), "Europe/Paris"); // Chamonix
  assertEquals(timeZoneAt(42.58, 1.67), "Europe/Andorra"); // Soldeu
  // Jackson Hole: the coarse lookup may say America/Boise near the border; same rules as Denver
  assertEquals(
    utcOffsetMs(Date.parse("2024-12-12T16:00:00Z"), timeZoneAt(43.59, -110.83)),
    -7 * H,
  );
  assertEquals(timeZoneAt(40.58, -111.64), "America/Denver"); // Alta
  assertEquals(timeZoneAt(43.68, -114.36), "America/Boise"); // Sun Valley
});

Deno.test("UTC offsets including daylight saving", () => {
  assertEquals(
    utcOffsetMs(Date.parse("2017-02-28T10:00:00Z"), "Europe/Vienna"),
    1 * H,
  );
  assertEquals(
    utcOffsetMs(Date.parse("2014-08-08T10:00:00Z"), "Europe/Vienna"),
    2 * H,
  );
  assertEquals(
    utcOffsetMs(Date.parse("2024-12-12T16:00:00.5Z"), "America/Denver"),
    -7 * H,
  );
});

Deno.test("wall clock to UTC", () => {
  assertEquals(
    new Date(
      wallClockToUtc(Date.parse("2017-02-28T10:42:59Z"), "Europe/Vienna"),
    ).toISOString(),
    "2017-02-28T09:42:59.000Z",
  );
  assertEquals(
    new Date(
      wallClockToUtc(Date.parse("2024-12-12T09:02:04Z"), "America/Denver"),
    ).toISOString(),
    "2024-12-12T16:02:04.000Z",
  );
});

Deno.test("series across the spring DST switch convert point by point", () => {
  // Vienna, 2015-03-29: 02:00 local jumps to 03:00
  const utc = wallClockSeriesToUtc(
    [Date.parse("2015-03-29T01:30:00Z"), Date.parse("2015-03-29T03:30:00Z")],
    "Europe/Vienna",
  );
  assertEquals(utc.map((t) => new Date(t).toISOString()), [
    "2015-03-29T00:30:00.000Z",
    "2015-03-29T01:30:00.000Z",
  ]);
});

Deno.test("GPX carries name, description and UTC point times", () => {
  const gpx = toGpx(
    [{
      lat: 47.00985,
      lng: 10.2883,
      ele: 1357,
      time: Date.parse("2026-11-29T07:19:17.928Z"),
    }],
    {
      name: "Ischgl - Silvretta Arena 2026-11-29",
      desc: "iSKI track 7647543 · test",
    },
  );
  for (
    const s of [
      "<name>Ischgl - Silvretta Arena 2026-11-29</name>",
      "<desc>iSKI track 7647543 · test</desc>",
      '<trkpt lat="47.00985" lon="10.2883">',
      "<ele>1357</ele>",
      "<time>2026-11-29T07:19:17.928Z</time>",
    ]
  ) assertEquals(gpx.includes(s), true, s);
});

Deno.test("GPX text is escaped and numbers never use exponents", async () => {
  const { decimal, escapeXml } = await import("./gpx.ts");
  assertEquals(escapeXml("Ski & <Fun>"), "Ski &amp; &lt;Fun&gt;");
  assertEquals(decimal(10.60943), "10.60943");
  assertEquals(decimal(2605.66666667), "2605.66666667");
  assertEquals(decimal(5e-7), "0.0000005");
  assertEquals(decimal(-1e-7), "-0.0000001");
});
