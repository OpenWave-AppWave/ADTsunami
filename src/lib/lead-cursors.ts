import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { appSetting } from "@/db/schema";
import { db } from "@/lib/db";
import type { Tx } from "@/lib/team";

/**
 * How far back lead polls read: the first poll of a source, and again whenever a new ad account appears. Meta keeps
 * leads for 90 days. Leads of an ad account we did not have yet were dropped as not ours (foreign); a poll reaching back
 * stores them now (each lead once, an erased one stays erased).
 */
export const BACKFILL_S = 90 * 86_400;

// v2: cursors written before 90-day backfills and rewinds; an older cursor reads as none, so the next poll backfills.
// Zernio's `pagesAt` / `forms`: the last check of the lead Pages, and per lead form the newest lead time read from it.
// `readAt`: per lead form when all its leads up to then were last read (ms); a rewind forgets it.
// `seenAt`: per form when it was last asked for, whatever the answer. `pageOf`: the Page it is on; `ended`: when a whole list
// of that Page no longer had it, though it was read whole within the hour before: it was read up to its end.
// `listedAt`: per Page when its forms were last asked for. `rewound`: when a rewind last reset the cursor (a poll that was running then does not write its old one back).
// `until` (by form, "all" for Zernio's poll): the end of the next window when the whole one held more than one read gives.
const perForm = z.record(z.string(), z.number());
const reads = { readAt: perForm.optional(), seenAt: perForm.optional(), pageOf: z.record(z.string(), z.string()).optional(), ended: perForm.optional(), listedAt: perForm.optional(), until: perForm.optional(), rewound: z.number().optional() };
const zernioCursor = z.object({ v: z.literal(2), since: z.number(), polledAt: z.number(), pagesAt: z.number().optional(), forms: perForm.optional(), ...reads });
const nativeCursor = z.object({ v: z.literal(2), polledAt: z.number(), forms: perForm, ...reads });
const CURSORS = { leads_cursor_zernio: zernioCursor, leads_cursor_native: nativeCursor } as const;
type CursorName = keyof typeof CURSORS;
export type Cursor<N extends CursorName> = Omit<z.infer<(typeof CURSORS)[N]>, "v">;

// The leads of a form count as known for this long after they were last read whole (native: every 5 minutes, Zernio:
// every 15), so a few failed reads in a row change nothing, and lost access does.
export const FORM_FRESH_MS = 60 * 60_000;

export async function readCursor<N extends CursorName>(name: N, tx: Tx | typeof db = db, lock = false): Promise<Cursor<N> | null> {
  const query = tx.select({ value: appSetting.value }).from(appSetting).where(eq(appSetting.name, name));
  const [row] = lock ? await query.for("update") : await query;
  return row ? ((CURSORS[name].safeParse(JSON.parse(row.value)).data as Cursor<N> | undefined) ?? null) : null;
}

export async function writeCursor<N extends CursorName>(name: N, value: Cursor<N>, tx: Tx | typeof db = db) {
  const row = { value: JSON.stringify({ v: 2, ...value }), updatedAt: new Date() };
  await tx.insert(appSetting).values({ name, ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
}

/** The cursor a poll starts from; the first one is written before anything is read, so that a rewind made meanwhile finds it. */
export async function startCursor<N extends CursorName>(name: N, first: Cursor<N>): Promise<Cursor<N>> {
  const stored = await readCursor(name);
  if (stored) return stored;
  // A row we cannot read (an older version) is no cursor either.
  await db.transaction(async (tx) => {
    const row = { value: JSON.stringify({ v: 2, ...first }), updatedAt: new Date() };
    const added = await tx.insert(appSetting).values({ name, ...row }).onConflictDoNothing().returning({ name: appSetting.name });
    if (!added.length && !(await readCursor(name, tx, true))) await writeCursor(name, first, tx);
  });
  return (await readCursor(name)) ?? first;
}

/**
 * Writes what a poll that started from `seen` found, unless a rewind reset the cursor meanwhile (the next poll then starts
 * from there: each lead is stored once, so nothing is lost) or it was removed. An earlier poll somebody asked for meanwhile stays asked for.
 */
export async function saveCursor<N extends CursorName>(name: N, seen: Cursor<N>, next: Partial<Cursor<N>>) {
  await db.transaction(async (tx) => {
    const current = await readCursor(name, tx, true);
    if (!current || current.rewound !== seen.rewound) return;
    const merged = { ...current, ...next } as Record<string, unknown>;
    for (const due of ["polledAt", "pagesAt"]) {
      const [was, is] = [seen, current].map((c) => (c as Record<string, unknown> | null)?.[due]);
      if (is !== was) merged[due] = is;
    }
    await writeCursor(name, merged as Cursor<N>, tx);
  });
}

const rewound = (forms: Record<string, number>, back: number) => Object.fromEntries(Object.entries(forms).map(([id, at]) => [id, Math.min(at, back)]));

/**
 * A new ad account appeared: both sources read the last 90 days again at their next tick; Zernio its forms as if new
 * (`readForm`). `ended` stays: a form that is gone cannot be read again (of the new account `leadKnowledge` does not take it).
 */
export async function rewindLeadCursors(tx: Tx, now = new Date()) {
  const back = Math.floor(now.getTime() / 1000) - BACKFILL_S;
  const zernio = await readCursor("leads_cursor_zernio", tx, true);
  if (zernio) await writeCursor("leads_cursor_zernio", { since: Math.min(zernio.since, back), polledAt: 0, pagesAt: 0, forms: {}, ended: zernio.ended, rewound: now.getTime() }, tx);
  const native = await readCursor("leads_cursor_native", tx, true);
  if (native) await writeCursor("leads_cursor_native", { polledAt: 0, forms: rewound(native.forms, back), ended: native.ended, rewound: now.getTime() }, tx);
}

/** A Zernio login was recorded (new or reconnected, maybe with another Page): its lead Pages are checked at the next tick. */
export async function checkLeadPagesSoon(tx: Tx) {
  await tx.update(appSetting).set({ value: sql`jsonb_set(${appSetting.value}::jsonb, '{pagesAt}', '0')::text` }).where(eq(appSetting.name, "leads_cursor_zernio"));
}
