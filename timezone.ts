import tzlookup from "@photostructure/tz-lookup";

/**
 * Time zone helpers. "Wall clock" times are local clock readings expressed as
 * if they were UTC epoch milliseconds (e.g. 10:42 in Vienna -> 10:42Z), which
 * is how several iSKI APIs store times.
 */

/** IANA time zone at a coordinate, e.g. "Europe/Vienna". */
export function timeZoneAt(lat: number, lon: number): string {
  return tzlookup(lat, lon);
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Local minus UTC, in ms, in `tz` at the instant `utcMs`. */
export function utcOffsetMs(utcMs: number, tz: string): number {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, fmt);
  }
  const p: Record<string, number> = {};
  for (const { type, value } of fmt.formatToParts(new Date(utcMs))) {
    if (type !== "literal") p[type] = Number(value);
  }
  const wholeSecond = Math.floor(utcMs / 1000) * 1000;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
    wholeSecond;
}

export function utcToWallClock(utcMs: number, tz: string): number {
  return utcMs + utcOffsetMs(utcMs, tz);
}

export function wallClockToUtc(wallMs: number, tz: string): number {
  const guess = wallMs - utcOffsetMs(wallMs, tz);
  return wallMs - utcOffsetMs(guess, tz);
}

/**
 * Converts a series of wall-clock times to UTC. The offset is computed at both
 * ends and reused when equal, so only tracks spanning a DST switch pay for a
 * per-point conversion.
 */
export function wallClockSeriesToUtc(wallMs: number[], tz: string): number[] {
  if (wallMs.length === 0) return [];
  const first = wallMs[0] - wallClockToUtc(wallMs[0], tz);
  const last = wallMs.at(-1)! - wallClockToUtc(wallMs.at(-1)!, tz);
  if (first === last) return wallMs.map((w) => w - first);
  return wallMs.map((w) => wallClockToUtc(w, tz));
}

export const DAY_MS = 24 * 60 * 60 * 1000;

export function startOfDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** How iSKI labelled a time: real UTC, or the local wall clock marked UTC. */
export type StoredAs = "utc" | "local";

/** Labelling of the closest track (by start) whose labelling is known. */
export function nearestStoredAs(
  start: number,
  known: { start: number; storedAs: StoredAs }[],
): StoredAs | undefined {
  let best: StoredAs | undefined;
  let bestDist = Infinity;
  for (const k of known) {
    const d = Math.abs(k.start - start);
    if (d < bestDist) {
      bestDist = d;
      best = k.storedAs;
    }
  }
  return best;
}
