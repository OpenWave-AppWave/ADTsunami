import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { adAccount, metaConnection, type PeriodLevel, periodCache } from "@/db/schema";
import type { Outcome, PeriodById } from "@/lib/ads-types";
import type { Provider } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { knownPeriod, readPeriod } from "@/lib/period-figures";

// Feature 026: Meta's figures of a whole period, read once per account, level and period. These tests own the ads tables.
const connectionId = randomUUID();
const ACCOUNT = "981";
const FIGURES = { reach: 400, impressions: 1000, spend: 12.5, uniqueOutboundClicks: 8 };
const both: PeriodLevel[] = ["campaign", "account"];
let n = 0;
/** A period no other test asked for: a failed read is not repeated for a minute. */
const fresh = () => ({ since: `2026-01-${String(++n).padStart(2, "0")}`, until: "2026-02-28" });

function source(answer: (level: PeriodLevel) => Outcome<PeriodById> | Promise<Outcome<PeriodById>> = (level) => ({ ok: true, value: { [level === "account" ? ACCOUNT : "9"]: FIGURES } })) {
  const calls: string[] = [];
  const provider = async () => ({ reach: async (level: PeriodLevel, id: string, since: string, until: string) => (calls.push(`${level}|${id}|${since}|${until}`), answer(level)) }) as unknown as Provider;
  return { calls, provider };
}
const waits = async () => (await db.select({ until: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, ACCOUNT)))[0].until;
const clean = () => db.execute(sql`delete from ad_account; delete from meta_connection`);

beforeAll(async () => {
  await clean();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Native", accountsListedAt: new Date() });
  await db.insert(adAccount).values({ id: ACCOUNT, name: "Sklep 981", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId });
});
beforeEach(async () => {
  await db.delete(periodCache);
  await db.update(adAccount).set({ waitUntil: null }).where(eq(adAccount.id, ACCOUNT));
});
afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("readPeriod", () => {
  it("asks Meta once per level and period, for the whole team, for 6 hours", async () => {
    const { calls, provider } = source();
    const period = fresh();
    expect(await knownPeriod(ACCOUNT, period, both)).toEqual({});
    expect(await readPeriod(randomUUID(), ACCOUNT, period, both, { provider })).toBeNull();
    expect(await readPeriod(randomUUID(), ACCOUNT, period, both, { provider })).toBeNull();
    expect(calls).toEqual(both.map((level) => `${level}|${ACCOUNT}|${period.since}|${period.until}`));
    expect(await knownPeriod(ACCOUNT, period, both)).toEqual({ campaign: { "9": FIGURES }, account: { [ACCOUNT]: FIGURES } });
    const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
    expect(Object.keys(await knownPeriod(ACCOUNT, period, both, later(6 * 60 - 1)))).toHaveLength(2);
    expect(await knownPeriod(ACCOUNT, period, both, later(6 * 60 + 1))).toEqual({});
    // Another period or level is another read; old answers go away with the next one.
    await db.update(periodCache).set({ fetchedAt: later(-7 * 60) });
    await readPeriod(randomUUID(), ACCOUNT, fresh(), ["ad"], { provider });
    expect(calls).toHaveLength(3);
    expect((await db.select().from(periodCache)).map((r) => r.level)).toEqual(["ad"]);
  });

  it("the same read asked for by two members at once goes out once", async () => {
    const { calls, provider } = source();
    const period = fresh();
    expect(await Promise.all([1, 2].map(() => readPeriod(randomUUID(), ACCOUNT, period, ["ad"], { provider })))).toEqual([null, null]);
    expect(calls).toHaveLength(1);
  });

  it("a failed read says so, is kept nowhere and is not repeated by the next refresh", async () => {
    const { calls, provider } = source(() => ({ ok: false, error: { kind: "transient", code: "timeout" } }));
    const period = fresh();
    expect(await readPeriod(randomUUID(), ACCOUNT, period, both, { provider })).toBe("unavailable");
    expect(await readPeriod(randomUUID(), ACCOUNT, period, both, { provider })).toBe("unavailable");
    expect(calls).toHaveLength(1);
    expect(await db.select().from(periodCache)).toEqual([]);
    // Nor does an exception get out.
    const broken = async () => Promise.reject(new Error("boom"));
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), both, { provider: broken })).toBe("unavailable");
  });

  it("a slow read is given up on, and is there the next time", async () => {
    let answer: (value: Outcome<PeriodById>) => void = () => {};
    const { calls, provider } = source(() => new Promise((resolve) => (answer = resolve)));
    const period = fresh();
    expect(await readPeriod(randomUUID(), ACCOUNT, period, ["campaign"], { provider, patienceMs: 300 })).toBe("slow");
    expect(await knownPeriod(ACCOUNT, period, ["campaign"])).toEqual({});
    answer({ ok: true, value: { "9": FIGURES } });
    expect(await readPeriod(randomUUID(), ACCOUNT, period, ["campaign"], { provider })).toBeNull();
    expect(calls).toHaveLength(1);
    expect(await knownPeriod(ACCOUNT, period, ["campaign"])).toEqual({ campaign: { "9": FIGURES } });
  });

  it("keeps the source's limits: its wait is the account's, our own counter's is not, and nothing is asked meanwhile", async () => {
    const until = new Date(Date.now() + 30 * 60_000);
    const limited = (local?: true) => source(() => ({ ok: false, error: { kind: "rate_limited", until, ...(local && { local }) } }));
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), both, { provider: limited(true).provider })).toBe("rate_limited");
    expect(await waits()).toBeNull();
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), both, { provider: limited().provider })).toBe("rate_limited");
    expect(await waits()).toEqual(until);
    const { calls, provider } = source();
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), both, { provider })).toBe("rate_limited");
    expect(calls).toEqual([]);
  });

  it("allows a member 60 reads an hour; what is known costs none", async () => {
    const { calls, provider } = source();
    const member = randomUUID();
    const days = Array.from({ length: 61 }, (_, i) => ({ since: `2025-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, "0")}`, until: "2025-12-31" }));
    const said = [];
    for (const period of days) said.push(await readPeriod(member, ACCOUNT, period, ["ad"], { provider }));
    expect(said).toEqual([...Array(60).fill(null), "rate_limited"]);
    expect(calls).toHaveLength(60);
    expect(await readPeriod(member, ACCOUNT, days[0], ["ad"], { provider })).toBeNull();
    expect(await readPeriod(randomUUID(), ACCOUNT, days[60], ["ad"], { provider })).toBeNull();
  });
});
