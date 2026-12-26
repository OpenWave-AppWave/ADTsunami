import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adAccount, metaConnection, type PeriodLevel, periodCache } from "@/db/schema";
import type { Outcome, PeriodById } from "@/lib/ads-types";
import type { Provider } from "@/lib/ads-sync";
import { db } from "@/lib/db";
import { insightsReach } from "@/lib/meta-graph";
import { knownPeriod, readObject, readPeriod } from "@/lib/period-figures";

// Feature 026: Meta's figures of a whole period, read once per account, level and period. These tests own the ads tables.
const connectionId = randomUUID();
const zernioId = randomUUID();
let ACCOUNT = "981";
const FIGURES = { reach: 400, impressions: 1000, spend: 12.5, uniqueOutboundClicks: 8 };
const both: PeriodLevel[] = ["campaign", "account"];
let n = 0;
let accounts = 9810;
/** A period no other test asked for: a failed read is not repeated for a minute. */
const fresh = () => ({ since: `2026-01-${String(++n).padStart(2, "0")}`, until: "2026-02-28" });

function source(answer: (level: PeriodLevel) => Outcome<PeriodById> | Promise<Outcome<PeriodById>> = (level) => ({ ok: true, value: { [level === "account" ? ACCOUNT : "9"]: FIGURES } })) {
  const calls: string[] = [];
  const provider = async () => ({ reach: async (level: PeriodLevel, id: string, since: string, until: string) => {
      calls.push(`${level}|${id}|${since}|${until}`);
      const said = await answer(level);
      return said.ok ? { ok: true, value: { objects: said.value } } : said;
    },
  }) as unknown as Provider;
  return { calls, provider };
}
async function newAccount(connection = connectionId) {
  const id = String(++accounts);
  await db.insert(adAccount).values({ id, name: `Sklep ${id}`, status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId: connection });
  return id;
}
const waits = async () => (await db.select({ until: adAccount.waitUntil }).from(adAccount).where(eq(adAccount.id, ACCOUNT)))[0].until;
const clean = () => db.execute(sql`delete from ad_account; delete from meta_connection`);

beforeAll(async () => {
  await clean();
  await db.insert(metaConnection).values([{ id: connectionId, kind: "native", label: "Native" }, { id: zernioId, kind: "zernio", label: "Zernio", zernioAccountId: "z1" }]);
});
beforeEach(async () => {
  await db.delete(periodCache);
  // An account of its own for every test: what one read counts against the account's hour.
  ACCOUNT = await newAccount();
});
afterEach(() => vi.unstubAllGlobals());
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
    // Unless a member asks for it: then it goes out once, also for two who press together.
    const good = source();
    expect(await Promise.all([1, 2].map(() => readPeriod(randomUUID(), ACCOUNT, period, ["campaign"], { provider: good.provider, again: true })))).toEqual([null, null]);
    expect(good.calls).toHaveLength(1);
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

  it("allows a member 60 reads an hour, and all members together 20 queries of one Zernio account; what is known costs none", async () => {
    const { calls, provider } = source();
    ACCOUNT = await newAccount(zernioId);
    const member = randomUUID();
    const days = Array.from({ length: 21 }, (_, i) => ({ since: `2025-01-${String(1 + i).padStart(2, "0")}`, until: "2025-12-31" }));
    const said = [];
    for (const period of days) said.push(await readPeriod(randomUUID(), ACCOUNT, period, ["ad"], { provider }));
    expect(said).toEqual([...Array(20).fill(null), "rate_limited"]);
    expect(calls).toHaveLength(20);
    expect(await waits()).toBeNull();
    expect(await readPeriod(member, ACCOUNT, days[0], ["ad"], { provider })).toBeNull();
    const more = [];
    for (let i = 0; i < 61; i++) more.push(await readPeriod(member, await newAccount(), days[0], ["ad"], { provider }));
    expect(more).toEqual([...Array(60).fill(null), "rate_limited"]);
  });

  it("counts every page of a long list against the account's hour, and leaves a native account to Meta's own limits", async () => {
    const long = Object.fromEntries(Array.from({ length: 9_600 }, (_, i) => [String(i + 1), FIGURES]));
    const { provider } = source(() => ({ ok: true, value: long }));
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), ["ad"], { provider })).toBeNull();
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), ["ad"], { provider })).toBeNull();
    ACCOUNT = await newAccount(zernioId);
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), ["ad"], { provider })).toBeNull();
    expect(await readPeriod(randomUUID(), ACCOUNT, fresh(), ["ad"], { provider })).toBe("rate_limited");
  });
});

describe("answers of Meta itself", () => {
  /** The native read with Meta's answer stubbed. */
  const native = (row: object, headers: Record<string, string> = {}) => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ data: [row] }), { headers }));
    const credentials = { appId: "1", appSecret: "s", token: "t" };
    return async () => ({ reach: (level: PeriodLevel, id: string, since: string, until: string) => insightsReach(credentials, id, level, since, until) }) as unknown as Provider;
  };

  it("usage close to Meta's limit pauses the account, or its whole connection, and the figures are kept", async () => {
    const throttle = (usage: object) => ({ "x-fb-ads-insights-throttle": JSON.stringify(usage) });
    const period = fresh();
    expect(await readPeriod(randomUUID(), ACCOUNT, period, ["account"], { provider: native({ reach: "4", impressions: "9" }, throttle({ acc_id_util_pct: 80 })) })).toBeNull();
    expect((await waits())?.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect((await knownPeriod(ACCOUNT, period, ["account"])).account?.[ACCOUNT]).toMatchObject({ reach: 4 });
    ACCOUNT = await newAccount();
    await readPeriod(randomUUID(), ACCOUNT, fresh(), ["account"], { provider: native({ reach: "4", impressions: "9" }, throttle({ app_id_util_pct: 80 })) });
    const connectionWaits = async () => (await db.select({ until: metaConnection.waitUntil }).from(metaConnection).where(eq(metaConnection.id, connectionId)))[0].until;
    expect((await connectionWaits())?.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    await db.update(metaConnection).set({ waitUntil: null });
  });

  it("Statistics, the comparison and Campaigns read one and the same reach, and one Meta leaves out is unknown, never 0", async () => {
    const period = fresh();
    let reach = 1000;
    const provider = async () => ({ reach: async () => ({ ok: true, value: { objects: { [ACCOUNT]: { ...FIGURES, reach } } } }) }) as unknown as Provider;
    const statistics = async () => (await readObject(randomUUID(), ACCOUNT, period, "account", ACCOUNT, { provider })).figures?.reach;
    expect(await statistics()).toBe(1000);
    reach = 1400;
    expect(await readPeriod(randomUUID(), ACCOUNT, period, ["account"], { provider })).toBeNull();
    expect((await knownPeriod(ACCOUNT, period, ["account"])).account?.[ACCOUNT]?.reach).toBe(1000);
    expect(await statistics()).toBe(1000);
    const [none, zero] = [fresh(), fresh()];
    expect(await readObject(randomUUID(), ACCOUNT, none, "account", ACCOUNT, { provider: native({ impressions: "5000", spend: "10" }) })).toEqual({ figures: null, error: null });
    expect(await readObject(randomUUID(), ACCOUNT, none, "campaign", `${ACCOUNT}1`, { provider: native({ campaign_id: `${ACCOUNT}1`, impressions: "5000" }) })).toEqual({ figures: null, error: null });
    expect((await readObject(randomUUID(), ACCOUNT, zero, "account", ACCOUNT, { provider: native({ reach: "0", impressions: "0" }) })).figures?.reach).toBe(0);
    expect(await readObject(randomUUID(), ACCOUNT, fresh(), "account", ACCOUNT, { provider: async () => null })).toEqual({ figures: null, error: "unavailable" });
  });
});
