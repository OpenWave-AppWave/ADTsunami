import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import type { ChangeT } from "@/lib/ad-change-text";
import { type AnalysisRow, rateRow, type RawRow, sumsOf } from "@/lib/ad-analysis";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import type { Basis } from "@/lib/ad-verdict";
import { type AdCell, type Cell, changesOf, costly, funnelOf, rankedAds, reachFigures, splitCost, summaryOf } from "@/lib/analysis-panel";
import { adText, attentionText, causeText, summaryText } from "@/lib/analysis-panel-text";

const bought = (s0: number, l0: number, s1: number, l1: number) => ({ before: { spend: s0, leads: l0 }, now: { spend: s1, leads: l1 } });
const cost = (all: ReturnType<typeof bought>[], when: "now" | "before") => all.reduce((sum, c) => sum + c[when].spend, 0) / all.reduce((sum, c) => sum + c[when].leads, 0);

describe("splitCost", () => {
  it("adds up to the account's change with new, stopped and zero-lead campaigns, and leads without spend", () => {
    const sets = [
      [bought(100, 5, 300, 5), bought(200, 10, 200, 14)],
      [bought(0, 0, 150, 3), bought(200, 10, 200, 9), bought(80, 4, 0, 0), bought(60, 0, 90, 0)],
      [bought(100, 4, 100, 4), bought(0, 2, 0, 1), bought(50, 0, 0, 3)],
      Array.from({ length: 60 }, (_, i) => bought((i * 37) % 160, (i * 7) % 6, (i * 53) % 140, (i * 5) % 6)),
    ];
    for (const set of sets) {
      const parts = splitCost(set);
      expect(parts?.reduce((sum, p) => sum + p.own + p.moved, 0)).toBeCloseTo(cost(set, "now") - cost(set, "before"), 9);
    }
  });

  it("tells a campaign's own cost from money that moved", () => {
    // Its lead went from 20 to 60 on the same money; the other one stands still.
    const [dearer, still] = splitCost([bought(120, 6, 120, 2), bought(120, 6, 120, 6)]) ?? [];
    expect(dearer.own).toBeCloseTo(10, 9);
    expect([dearer.moved, still.own, still.moved].map((v) => Math.abs(v) < 1e-9)).toEqual([true, true, true]);
    // Nobody got dearer: 100 of the money moved from leads at 10 to leads at 50.
    const parts = splitCost([bought(200, 20, 100, 10), bought(100, 2, 200, 4)]) ?? [];
    expect(parts.every((p) => Math.abs(p.own) < 1e-9 && p.moved > 0)).toBe(true);
  });

  it("counts a new or stopped campaign as moved money, by whether it is better than the account", () => {
    const [, cheap] = splitCost([bought(100, 2, 100, 2), bought(0, 0, 100, 10)]) ?? [];
    expect(cheap.own).toBe(0);
    expect(cheap.moved).toBeLessThan(0);
    const [, stopped] = splitCost([bought(100, 2, 100, 2), bought(100, 10, 0, 0)]) ?? [];
    expect(stopped.moved).toBeGreaterThan(0);
  });

  it("has nothing to split while a period has no cost per lead", () => {
    expect(splitCost([])).toBeNull();
    expect(splitCost([bought(0, 0, 100, 2)])).toBeNull();
    expect(splitCost([bought(100, 0, 100, 2)])).toBeNull();
    expect(splitCost([bought(100, 2, 100, 0)])).toBeNull();
  });
});

const EMPTY: Cell = { spend: 0, impressions: 0, linkClicks: 0, linksUnknown: 0, leads: 0, meetings: 0, qualified: 0, won: 0, valued: 0, revenue: 0 };
const cell = (campaign: string | null, now: boolean, spend: number, leads: number, ad = `ad-${campaign}`): AdCell => ({ ...EMPTY, campaign, ad, now, spend, leads });
const names = new Map([
  ["a", "Kept"],
  ["n", "Fresh"],
  ["s", "Gone"],
  ["o", "Awareness"],
]);
const mixed = [cell("a", false, 200, 10), cell("a", true, 300, 6), cell("n", true, 100, 4), cell("s", false, 100, 5), cell("o", false, 500, 0), cell("o", true, 900, 2), cell(null, true, 0, 1)];
const isBought = (c: AdCell) => c.campaign !== "o";

describe("changesOf", () => {
  const changes = changesOf(mixed, isBought, names);

  it("names new and stopped campaigns, and its parts add up to the account's change of leads and of cost", () => {
    expect(changes.rows.map((r) => [r.id, r.kind, r.otherGoal, r.leads.part]).sort()).toEqual([
      ["a", "running", false, -4],
      ["n", "new", false, 4],
      ["o", "running", true, 2],
      ["s", "stopped", false, -5],
      [null, "running", false, 1],
    ].sort());
    expect(changes.leads).toEqual({ before: 15, now: 13, change: -2 });
    expect(changes.rows.reduce((sum, r) => sum + r.leads.part, 0)).toBe(-2);
    // 300 for 15 leads, then 400 for 11: the awareness campaign's money and leads are in neither.
    expect(changes.cpl?.change).toBeCloseTo(400 / 11 - 20, 9);
    expect(changes.rows.reduce((sum, r) => sum + (r.cpl?.part ?? 0), 0)).toBeCloseTo(400 / 11 - 20, 9);
    expect((changes.cpl?.own ?? 0) + (changes.cpl?.moved ?? 0)).toBeCloseTo(changes.cpl?.change ?? Number.NaN, 9);
    expect(changes.rows.find((r) => r.id === "o")?.cpl).toBeNull();
  });

  it("still splits the leads when the cost has nothing to be compared with", () => {
    const first = changesOf([cell("n", true, 100, 4), cell("o", true, 50, 0)], isBought, names);
    expect(first).toMatchObject({ cpl: null, leads: { before: 0, now: 4, change: 4 }, rows: [{ id: "n", kind: "new", cpl: null }] });
  });
});

const both = (now: Partial<Cell>, before: Partial<Cell>) => ({ now: { ...EMPTY, ...now }, before: { ...EMPTY, ...before } });
const summary = (now: Partial<Cell>, before: Partial<Cell>, known: Partial<{ now: boolean; before: boolean; leads: boolean }> = {}, own = both(now, before)) => summaryOf(both(now, before), own, { now: true, before: true, leads: true, ...known }, null, 5);

describe("summaryOf", () => {
  it.each([
    ["better", { spend: 200, leads: 20 }, { spend: 200, leads: 10 }],
    ["better", { spend: 200, leads: 10 }, { spend: 300, leads: 10 }],
    ["worse", { spend: 300, leads: 10 }, { spend: 200, leads: 10 }],
    ["mixed", { spend: 100, leads: 10 }, { spend: 400, leads: 20 }],
    ["same", { spend: 202, leads: 20 }, { spend: 200, leads: 20 }],
    ["few", { spend: 200, leads: 3 }, { spend: 200, leads: 4 }],
    ["noLeads", { spend: 200, leads: 0 }, { spend: 200, leads: 6 }],
    ["first", { spend: 200, leads: 6 }, { spend: 200, leads: 0 }],
    ["started", { spend: 200, leads: 6 }, { spend: 0, leads: 0 }],
    ["noSpend", { spend: 0, leads: 1 }, { spend: 200, leads: 6 }],
  ])("says %s", (state, now, before) => {
    expect(summary(now, before).state).toBe(state);
  });

  it("judges nothing by what is not known", () => {
    const [now, before] = [{ spend: 300, leads: 10 }, { spend: 200, leads: 10 }];
    expect(summary(now, before, { now: false }).state).toBe("incomplete");
    expect(summary(now, before, { leads: false }).state).toBe("leadsUnknown");
    expect(summary(now, before, { before: false })).toMatchObject({ state: "noBefore", figures: { cpl: { now: 30, before: null } } });
    expect(summary(now, before, {}, both({}, {})).state).toBe("otherGoals");
  });

  it("points at the campaign that moved the cost most the way it went, and says what about it did", () => {
    const cells = [cell("a", false, 200, 10), cell("a", true, 200, 5), cell("n", false, 100, 5), cell("n", true, 100, 6)];
    const all = both({ spend: 300, leads: 11 }, { spend: 300, leads: 15 });
    const found = summaryOf(all, all, { now: true, before: true, leads: true }, changesOf(cells, isBought, names), 5);
    expect(found).toMatchObject({ state: "worse", cost: "up", leads: "down", cause: { figure: "cpl", direction: "up", name: "Kept", how: "own", before: 20, now: 40 } });
    // The only campaign is the account: nothing to point at.
    expect(summaryOf(all, all, { now: true, before: true, leads: true }, changesOf(cells.slice(0, 2), isBought, names), 5).cause).toBeNull();
  });
});

describe("the sentences", () => {
  const says = ([locale, messages]: (typeof LOCALES)[number]) => ({ t: createTranslator({ locale, messages: messages as typeof en, namespace: "analysis" }) as unknown as ChangeT, format: createFormatter({ locale, timeZone: "UTC" }), currency: "JPY" });
  const LOCALES = [["pl", pl], ["en", en]] as const;
  const plain = (text: string | null) => (text ?? "").replace(/[\u00a0\u202f]/g, " ");

  it("are whole in both languages, in a currency without decimals", () => {
    const [polish, english] = LOCALES.map(says);
    const worse = summary({ spend: 30000, leads: 10 }, { spend: 24000, leads: 12 });
    expect(plain(summaryText(polish, worse))).toBe("Gorzej: lead kosztuje 3000 JPY, o 50% więcej, a leadów jest 10, o 2 mniej.");
    expect(plain(summaryText(english, worse))).toBe("Worse: a lead costs ¥3,000, 50% more, and there are 10 leads, 2 fewer.");
    expect(plain(summaryText(polish, summary({ spend: 30000, leads: 0 }, { spend: 24000, leads: 12 })))).toBe("Gorzej: 30 000 JPY wydane i ani jednego leada, a poprzednio było ich 12.");
    expect(plain(attentionText(polish, { kind: "over", type: "campaign", id: "1", name: "Zima", campaign: null, cpl: 6000, base: 4000, basis: "campaign", stake: 1 }))).toBe("Lead za 6000 JPY, o 50% powyżej maks. CPL kampanii (4000 JPY)");
    expect(plain(adText(english, { id: "1", name: "Ad", campaign: null, image: null, spend: 1, leads: 1, cpl: 2000, base: 4000, basis: "average", verdict: "scale", reason: { kind: "cpl", value: 2000, base: 4000 } }))).toBe("A lead for ¥2,000, 50% under the account's average (¥4,000)");
  });

  it.each(LOCALES)("say every state and cause (%s)", (...locale) => {
    const say = says(locale);
    const base = summary({ spend: 300, leads: 10 }, { spend: 200, leads: 10 });
    const states = Object.keys(locale[1].analysis.summary) as (typeof base)["state"][];
    for (const state of states) for (const cost of ["up", "down", "same"] as const) for (const leads of ["up", "down", "same"] as const) expect(summaryText(say, { ...base, state, cost, leads })).not.toMatch(/[{}]|analysis\./);
    for (const how of Object.keys(locale[1].analysis.cause.how) as "own"[]) {
      const text = causeText(say, { ...base, cause: { figure: "cpl", direction: "up", name: "A {b}", how, part: 2, change: 3, before: null, now: 4 } });
      expect(text).toContain("A {b}");
      expect(text).not.toContain("analysis.");
    }
  });
});

describe("funnelOf", () => {
  const now = { ...EMPTY, impressions: 10000, linkClicks: 200, leads: 20, meetings: 10, qualified: 5, won: 1 };
  const before = { ...EMPTY, impressions: 10000, linkClicks: 200, leads: 40, meetings: 20, qualified: 12, won: 4 };

  it("rates every step by the one before, and marks the one that fell most", () => {
    const steps = funnelOf({ now, before, whole: true }, 5);
    expect(steps.map((s) => s.rate)).toEqual([null, 0.02, 0.1, 0.5, 0.5, 0.2]);
    expect(steps.map((s) => (typeof s.change === "number" ? Number(s.change.toFixed(2)) : s.change))).toEqual([null, 0, -0.5, 0, -0.17, -0.4]);
    expect(steps.filter((s) => s.worst).map((s) => s.step)).toEqual(["leads"]);
  });

  it("does not compare a share of too few", () => {
    const steps = funnelOf({ now: { ...now, qualified: 4, won: 0 }, before, whole: true }, 5);
    expect(steps[5]).toMatchObject({ count: 0, rate: 0, change: null, worst: false });
  });

  it("says no data for a step nobody records or a day that did not say, and goes on from the step before it", () => {
    const steps = funnelOf({ now: { ...now, meetings: 0, linksUnknown: 1 }, before: { ...before, meetings: 0 }, whole: true }, 5);
    expect(steps[1]).toMatchObject({ count: null, rate: null });
    expect(steps[2]).toMatchObject({ of: "impressions", rate: 0.002 });
    expect(steps[3]).toMatchObject({ count: null, rate: null, change: null });
    expect(steps[4]).toMatchObject({ of: "leads", rate: 0.25 });
    // Nothing came of any lead yet: that is a zero.
    expect(funnelOf({ now: { ...now, meetings: 0, qualified: 0, won: 0 }, before: null, whole: true }, 5).slice(3).map((s) => s.count)).toEqual([0, 0, 0]);
  });

  it("does not hold leads of every day against clicks of some", () => {
    expect(funnelOf({ now, before: null, whole: false }, 5).slice(0, 4).map((s) => [s.count, s.rate])).toEqual([[null, null], [null, null], [20, null], [10, 0.5]]);
  });
});

describe("ads and what needs attention", () => {
  const basis: Basis = { kind: "target", cpl: 40 };
  const raw = (key: string, spend: number, leads: number, extra: Partial<RawRow> = {}): RawRow => ({ ...sumsOf({ spend, leads }), key, name: `Name ${key}`, parent: "Campaign", otherGoal: false, maxCpl: null, status: "active", format: null, image: null, resultType: null, ...extra });
  const rate = (r: RawRow, of = basis, unread = false): AnalysisRow => rateRow(r, of, null, DEFAULT_SCORE_RULES, unread);

  it("ranks ads by their verdicts only", () => {
    const { best, weakest, judged } = rankedAds([rate(raw("good", 200, 10)), rate(raw("better", 100, 10)), rate(raw("fine", 400, 10)), rate(raw("bad", 800, 8)), rate(raw("none", 500, 0)), rate(raw("small", 20, 1)), rate(raw("other", 900, 0, { otherGoal: true })), rate(raw("unread", 900, 1), basis, true)], basis, null);
    expect(best.map((a) => a.id)).toEqual(["better", "good"]);
    // 500 without a lead, and 800 where 8 leads should have cost 320.
    expect(weakest.map((a) => a.id)).toEqual(["none", "bad"]);
    expect(judged).toBe(5);
  });

  it("lists running campaigns over the target or their maximum, then ads of the others, most money first", () => {
    const campaigns = [rate(raw("c1", 450, 10)), rate(raw("c2", 380, 10)), rate(raw("c3", 380, 10, { maxCpl: 20 })), rate(raw("c4", 9000, 10, { status: "paused" })), rate(raw("c5", 900, 0, { otherGoal: true }))];
    const ads = [rate(raw("in-c1", 300, 0)), rate(raw("in-c2", 200, 0)), rate(raw("watched", 460, 10)), rate(raw("off", 800, 0, { status: "paused" }))];
    const found = costly(campaigns, ads, new Map([["in-c1", "c1"], ["in-c2", "c2"], ["watched", "c2"], ["off", "c2"]]), basis);
    expect(found.map((a) => [a.id, a.kind, "stake" in a && a.stake])).toEqual([
      ["in-c2", "noLeads", 200],
      ["c3", "over", 180],
      ["c1", "over", 50],
    ]);
    expect(found[1]).toMatchObject({ basis: "campaign", cpl: 38, base: 20 });
  });

  it("holds a cost against the account's average only once the verdict is to stop", () => {
    const average: Basis = { kind: "average", cpl: 40 };
    expect(costly([rate(raw("c1", 450, 10), average), rate(raw("c2", 900, 10), average)], [], new Map(), average).map((a) => a.id)).toEqual(["c2"]);
  });
});

it("takes reach and frequency from Meta's own rows of both periods, unknown without them", () => {
  const read = (reach: number, impressions: number) => ({ account: { "1": { reach, impressions, spend: 1, uniqueOutboundClicks: null } } });
  expect(reachFigures("1", read(100, 300), read(80, 160))).toEqual({ reach: { value: 100, previous: 80, change: 0.25 }, frequency: { value: 3, previous: 2, change: 0.5 } });
  expect(reachFigures("1", read(100, 300), {})).toMatchObject({ reach: { value: 100, change: null } });
  expect(reachFigures("1", {}, {})).toMatchObject({ reach: { value: null, change: null }, frequency: { value: null } });
});
