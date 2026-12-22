// Dates and periods of alerts and digests (feature 010): pure, so time zones and DST are unit tested.

import type { Period } from "@/lib/stats";

export type DigestKind = "daily" | "weekly";

export const DEFAULT_TEAM_TIME_ZONE = "Europe/Warsaw";
/** Digests go out from this hour (team time zone) on. */
export const SEND_HOUR = 8;

export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const TIME_ZONES = new Set([...Intl.supportedValuesOf("timeZone"), "UTC"]);
export const isTimeZone = (value: string) => TIME_ZONES.has(value);

/** The wall clock in a time zone: its date, hour (0–23) and ISO weekday (1 = Monday). */
export function localTime(now: Date, timeZone: string): { date: string; hour: number; weekday: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hourCycle: "h23", weekday: "short" })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, hour: Number(parts.hour), weekday: ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1 };
}

/** The last `days` days ending today in the time zone (an alert window: 1 = today only). */
export function lastDays(days: number, now: Date, timeZone: string): Period {
  const { date } = localTime(now, timeZone);
  return { since: addDays(date, -(days - 1)), until: date };
}

/**
 * The last complete period of a digest, in the team time zone: yesterday (daily) or the Monday–Sunday week before the
 * current one (weekly), with the period before it for the changes and its key in `digest_sent`.
 */
export function digestPeriod(kind: DigestKind, now: Date, timeZone: string): { key: string; period: Period; previous: Period } {
  const { date, weekday } = localTime(now, timeZone);
  if (kind === "daily") {
    const day = addDays(date, -1);
    return { key: `daily:${day}`, period: { since: day, until: day }, previous: { since: addDays(day, -1), until: addDays(day, -1) } };
  }
  const monday = addDays(date, -(weekday - 1) - 7);
  return { key: `weekly:${monday}`, period: { since: monday, until: addDays(monday, 6) }, previous: { since: addDays(monday, -7), until: addDays(monday, -1) } };
}

/** Whether a digest is due: from 08:00 in the team time zone, every day (daily) or on Mondays (weekly). */
export function digestDue(kind: DigestKind, now: Date, timeZone: string): boolean {
  const { hour, weekday } = localTime(now, timeZone);
  return hour >= SEND_HOUR && (kind === "daily" || weekday === 1);
}
