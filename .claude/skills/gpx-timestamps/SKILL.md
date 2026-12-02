---
name: gpx-timestamps
description: How iSKI labels times differently per era and on DST days, how this repo derives true UTC times for GPX, and scripts to cross-check the result across sources. Use before touching any time/timezone code, when GPX times look shifted by 1-2 hours, or after changing how GPX files are built.
---

# GPX timestamps

iSKI's time labels can't be trusted: older data stores the **local wall clock
labelled as UTC**. GPX times are therefore derived from local clock readings
plus the real time zone at the track (`timeZoneAt` = `@photostructure/tz-lookup`
on the first point). Never use a label directly, and never "fix" a whole-hour
offset by rounding without knowing which reading is right.

## What iSKI stores

| Field                                 | 2013–2017  | 2018 – early 2020 | late 2020 → |
| ------------------------------------- | ---------- | ----------------- | ----------- |
| iski.cc `startdate`                   | wall clock | wall clock        | UTC         |
| iski.cc details epochs                | UTC        | wall clock        | UTC         |
| iski.app `geom_wgs_simplified` epochs | UTC        | wall clock        | UTC         |
| iski.app `started_at_local`           | wall clock | wall clock        | wall clock  |

(No ski tracks between March and October 2020, so the boundary is clean.)

- Share geometry `time` is ms since local midnight: the clock reading in older
  tracks, the elapsed time since midnight in newer ones. They differ only on DST
  switch days (by 1 h).
- On DST days `started_at_local` can be UTC + the offset at local midnight
  rather than the real wall clock.
- Some iski.app tracks have `started_at_*` from another day (see `iski-apis`).
- tz-lookup may return a neighbouring zone near borders (e.g. Jackson Hole →
  `America/Boise`); fine as long as the rules match — test offsets, not names.

## How the code resolves it

- `pointsFromShare` (iski_cc.ts): tries startdate as UTC/wall clock × share time
  as clock/elapsed; keeps the combination that puts the first point closest to
  the startdate.
- `pointsFromDetails`: needs to know how the startdate was stored; for tracks
  without share geometry that is taken from the nearest track that has it
  (`nearestStoredAs`), then the details reading closer to the real start wins.
- `viewLabel` / `pointsFromView` (iski_app.ts): compare the first point with
  `started_at_local` (also via the midnight offset); if they're > 3 h apart the
  start fields are unrelated and the labelling comes from neighbouring tracks.
- Every GPX `<desc>` records the source and interpretation used.

Add a unit test with real values for every new quirk (see `iski_cc_test.ts`,
`iski_app_test.ts`).

## Cross-checks

Run from the repo root after `deno task export` (or `--offline`):

```sh
# iski.cc: details points vs share geometry at the same places, per year
deno run --allow-read=out .claude/skills/gpx-timestamps/scripts/share_vs_details.ts

# iski.app GPX vs iski.cc GPX of the same recording
deno run --allow-read=out .claude/skills/gpx-timestamps/scripts/app_vs_cc.ts
```

Expected: no differences of an hour or more (exit code 0). Differences of a few
minutes come from matching points by position on repeated lift laps — confirm by
comparing first/last point times of that pair. Tracks with no counterpart are
listed; they are days that exist on one site only.
