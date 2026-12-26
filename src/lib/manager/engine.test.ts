import { describe, expect, it } from "vitest";
import { type AccountFacts, type AdFact, accountPhase, type AdsetFact, type BudgetFact, budgetStep, byStake, DEFAULT_MANAGER_RULES, explanationSchema, hormozi, managerRulesSchema, nextVariable, recommend, stillCovered, weekRoom } from "./engine";

const ad = (over: Partial<AdFact> = {}): AdFact => ({ id: "7101", name: "Ad", adsetId: "8101", active: true, rejected: false, spare: false, spend: 0, leads: 0, deliveryDays: 5, spend7: 0, days7: 0, adsetChangedDaysAgo: null, tired: false, frequency: null, freshAdDaysAgo: null, ...over });
const set = (over: Partial<AdsetFact> = {}): AdsetFact => ({ id: "8101", name: "Set", campaignId: "9001", spend: 0, leads: 0, deliveryDays: 5, spend7: 0, days7: 0, changedDaysAgo: null, ...over });
const holder = (over: Partial<BudgetFact> = {}): BudgetFact => ({ type: "campaign", id: "9001", name: "Camp", daily: 100, spend7: 300, days7: 7, leads7: 10, daysNearBudget: 5, changedDaysAgo: null, ...over });
const facts = (over: Partial<AccountFacts> = {}): AccountFacts => ({
  currency: "PLN",
  writable: true,
  target: 50,
  dailyCap: null,
  weeklyCap: null,
  window: 14,
  // Phase "track" unless a test says otherwise (more_ads stays out).
  spend14: 100,
  leads14: 4,
  spend30: 800,
  leads30: 20,
  weekSpend: 0,
  todaySpend: 0,
  daysLeft: 0,
  budgetsTotal: 100,
  budgetsKnown: true,
  ads: [],
  adsets: [],
  budgets: [],
  medianContactMinutes: 2,
  uncontactedOver24h: 0,
  testThisWeek: true,
  ctr7: 0.02,
  ctr30: 0.02,
  failedTests: {},
  ...over,
});
const kinds = (f: AccountFacts, rules = DEFAULT_MANAGER_RULES) => recommend("1001", f, rules).map((r) => r.kind);
const only = (f: AccountFacts, kind: string) => recommend("1001", f).filter((r) => r.kind === kind);

describe("a campaign for another goal than leads (feature 022)", () => {
  it("gets no pause and no budget change by its leads, while its budget still counts under the caps", () => {
    const otherGoal = true;
    const spent = { spend: 900, spend7: 900, days7: 7 };
    const f = (goal: boolean) =>
      facts({
        ads: ["1", "2"].map((id) => ad({ id, ...spent, otherGoal: goal })).concat(ad({ id: "3", adsetId: "8102", spend: 100, leads: 5 })),
        adsets: [set({ ...spent, otherGoal: goal }), set({ id: "8102", spend: 100, leads: 5 })],
        budgets: [holder({ spend7: 1800, leads7: 0, otherGoal: goal })],
      });
    expect(kinds(f(false))).toEqual(["pause_adset", "cut_budget"]);
    expect(kinds(f(otherGoal))).toEqual([]);
    expect(kinds(facts({ budgets: [holder({ otherGoal })] }))).toEqual([]);
    expect(kinds(facts({ budgets: [holder()] }))).toEqual(["scale_budget"]);
    expect(kinds(facts({ dailyCap: 200, budgetsTotal: 200, budgets: [holder(), holder({ id: "9002", otherGoal })] }))).toEqual([]);
  });
});

describe("an object some of whose leads may not have reached us", () => {
  it("gets nothing that rests on their number or cost, with a target or an average, while the rest of the account is judged as always", () => {
    const spent = { spend: 900, spend7: 900, days7: 7 };
    const f = (leadsUnread: boolean, target: number | null) =>
      facts({
        target,
        testThisWeek: false,
        uncontactedOver24h: 3,
        ads: ["1", "2"].map((id) => ad({ id, ...spent, leadsUnread })).concat(ad({ id: "3", adsetId: "8102", spend: 100, leads: 5, rejected: true }), ad({ id: "4", adsetId: "8103", ...spent })),
        adsets: [set({ ...spent, leadsUnread }), set({ id: "8102", spend: 100, leads: 5 })],
        budgets: [holder({ spend7: 1800, leads7: 0, leadsUnread }), holder({ id: "9002", leadsUnread })],
      });
    for (const target of [50, null]) {
      expect(kinds(f(false, target))).toEqual(expect.arrayContaining(["pause_adset", "cut_budget", "new_test"]));
      expect(kinds(f(true, target)).sort()).toEqual(["fix_nurture", "fix_rejected", "new_test", "pause_ad"]);
      expect(only(f(true, target), "pause_ad").map((r) => r.objectId)).toEqual(["4"]);
    }
    expect(kinds(facts({ budgets: [holder()] }))).toEqual(["scale_budget"]);
    expect(kinds(facts({ budgets: [holder({ leadsUnread: true })] }))).toEqual([]);
  });
});

describe("one saving is counted once", () => {
  const spent = { leads: 0, days7: 7 };
  // 213 a day against a budget of 200: a pause of 149 and one of 64 a day leave nothing to cut.
  const f = (second: Partial<AdFact> = {}) =>
    facts({
      ads: [ad({ id: "1", campaignId: "9001", spend: 1043, spend7: 1043, ...spent }), ad({ id: "2", campaignId: "9001", spend: 448, spend7: 448, ...spent, ...second })],
      budgets: [holder({ daily: 200, spend7: 1491, leads7: 0 })],
    });
  // What a member sees; a covered cut is kept for autopilot.
  const kinds = (of: AccountFacts) => recommend("1001", of).filter((r) => !r.snapshot.covered).map((r) => r.kind);
  it("shows no cut of a budget that the pauses beside it already bring under the lower one", () => {
    expect(kinds(f())).toEqual(["pause_ad", "pause_ad"]);
    // What is left, 64 a day, is under 160 as well.
    expect(kinds(f({ leads: 40 }))).toEqual(["pause_ad"]);
    const holdsIt = (over: Partial<BudgetFact>) => kinds({ ...f(), budgets: [holder({ daily: 200, spend7: 1491, leads7: 0, ...over })] });
    expect(holdsIt({ type: "adset", id: "8101" })).toEqual(["pause_ad", "pause_ad"]);
    // A budget of something else, or one that is still passed without them.
    expect(holdsIt({ id: "9002" })).toEqual(["pause_ad", "pause_ad", "cut_budget"]);
    expect(holdsIt({ spend7: 3000 })).toEqual(["pause_ad", "pause_ad", "cut_budget"]);
  });

  it("keeps such a cut for autopilot, covered as long as the pauses made leave no more than the lower budget", () => {
    const [cut] = only(f(), "cut_budget");
    expect(cut.snapshot).toMatchObject({ budgetAfter: 160, covered: { spent: 213, by: [{ id: "1", name: "Ad", spent: 149 }, { id: "2", name: "Ad", spent: 64 }] } });
    // One saving stands in the plan once: with the pauses.
    expect([cut.snapshot.effect, cut.snapshot.stake]).toEqual([undefined, undefined]);
    const covered = (...paused: string[]) => stillCovered(cut.snapshot, new Set(paused));
    expect([covered(), covered("2"), covered("1"), covered("1", "2")]).toEqual([false, true, true, true]);
    expect(stillCovered({ ...cut.snapshot, covered: undefined }, new Set(["1", "2"]))).toBe(false);
  });

  it("an ad set to pause counts for its campaign, a dismissed pause for nothing", () => {
    const sets = facts({
      adsets: [set({ spend: 900, spend7: 900, days7: 7 }), set({ id: "8102", spend: 100, leads: 5 })],
      ads: ["1", "2"].map((id) => ad({ id, campaignId: "9001" })).concat(ad({ id: "3", adsetId: "8102", campaignId: "9001", spend: 100, leads: 5 })),
      budgets: [holder({ spend7: 1000, leads7: 0 })],
    });
    expect(kinds(sets)).toEqual(["pause_adset"]);
    expect(recommend("1001", sets, DEFAULT_MANAGER_RULES, new Set(["pause_adset:8101"])).map((r) => r.kind)).toEqual(["cut_budget"]);
  });
});

describe("a campaign with its own maximum CPL (feature 025)", () => {
  const maxCpl = 100;
  const pays = { spend: 160, spend7: 160, days7: 5 };

  it("is judged by it instead of the account's target or average, and says so", () => {
    const f = (own: number | null, target: number | null = 50) =>
      facts({ target, ads: [ad({ ...pays, maxCpl: own })], budgets: [holder({ spend7: 480, leads7: 4, daysNearBudget: 0, maxCpl: own })] });
    // Without a lead for 160 and at 120 a lead: too much for a target of 50, not for a maximum of 100.
    expect(kinds(f(null))).toEqual(["pause_ad", "cut_budget"]);
    expect(kinds(f(maxCpl))).toEqual([]);
    const strict = recommend("1001", f(20));
    expect(strict.map((r) => r.kind)).toEqual(["pause_ad", "cut_budget"]);
    for (const r of strict) expect(r.snapshot).toMatchObject({ basis: "campaign", maxCpl: 20, target: 50 });
    // Also where the account has nothing to compare with.
    expect(kinds({ ...f(20, null), leads30: 0 })).toEqual(["pause_ad", "cut_budget"]);
    expect(kinds({ ...f(null, null), leads30: 0 })).toEqual([]);
  });

  it("an ad set too, while another campaign keeps the account's target", () => {
    const pair = (campaignId: string, own: number | null) => [set({ id: `${campaignId}1`, campaignId, ...pays, maxCpl: own }), set({ id: `${campaignId}2`, campaignId, spend: 50, leads: 5, maxCpl: own })];
    const adsets = [...pair("1", maxCpl), ...pair("2", null)];
    const ads = adsets.flatMap((s) => ["a", "b"].map((n) => ad({ id: s.id + n, adsetId: s.id, spend: s.spend / 2, leads: s.leads, maxCpl: s.maxCpl })));
    expect(only(facts({ adsets, ads }), "pause_adset").map((r) => r.objectId)).toEqual(["21"]);
  });

  it("may be raised without an account target, never above the caps", () => {
    const f = (over: Partial<AccountFacts>) => facts({ target: null, budgets: [holder({ maxCpl })], ...over });
    expect(only(f({}), "scale_budget")[0]).toMatchObject({ proposed: { before: 100, after: 120 }, snapshot: { basis: "campaign", maxCpl } });
    expect(kinds(f({ budgets: [holder()] }))).toEqual([]);
    expect(only(f({ dailyCap: 110 }), "scale_budget")[0].proposed).toMatchObject({ after: 110 });
    expect(kinds(f({ dailyCap: 110, budgetsKnown: false }))).toEqual([]);
  });
});

describe("pause_ad", () => {
  it("pauses an ad that spent 2 × target without a lead, not one a cent short", () => {
    expect(only(facts({ ads: [ad({ spend: 100 })] }), "pause_ad")).toHaveLength(1);
    expect(only(facts({ ads: [ad({ spend: 99.99 })] }), "pause_ad")).toHaveLength(0);
  });

  it("pauses an ad with leads only at 3 × target spend and CPL ≥ 2 × target", () => {
    expect(only(facts({ ads: [ad({ spend: 150, leads: 1 })] }), "pause_ad")).toHaveLength(1);
    expect(only(facts({ ads: [ad({ spend: 149, leads: 1 })] }), "pause_ad")).toHaveLength(0);
    // CPL 75 < 100: still under 2 × target.
    expect(only(facts({ ads: [ad({ spend: 150, leads: 2 })] }), "pause_ad")).toHaveLength(0);
  });

  it("waits for 3 delivery days, a quiet ad set, and never touches a paused ad", () => {
    expect(only(facts({ ads: [ad({ spend: 200, deliveryDays: 2 })] }), "pause_ad")).toHaveLength(0);
    expect(only(facts({ ads: [ad({ spend: 200, deliveryDays: 3 })] }), "pause_ad")).toHaveLength(1);
    expect(only(facts({ ads: [ad({ spend: 200, adsetChangedDaysAgo: 2.9 })] }), "pause_ad")).toHaveLength(0);
    expect(only(facts({ ads: [ad({ spend: 200, adsetChangedDaysAgo: 3 })] }), "pause_ad")).toHaveLength(1);
    expect(only(facts({ ads: [ad({ spend: 200, active: false })] }), "pause_ad")).toHaveLength(0);
  });

  it("keeps every number it used, and marks a read-only account's row as advice", () => {
    const [row] = only(facts({ writable: false, ads: [ad({ spend: 120 })] }), "pause_ad");
    expect(row.snapshot).toMatchObject({ spend: 120, leads: 0, cpl: null, target: 50, deliveryDays: 5, window: 14, reasons: ["no_leads"], writable: false });
    expect(row.proposed).toEqual({ type: "pause", objectType: "ad" });
  });
});

describe("pause_adset", () => {
  const spent = { spend: 60, spend7: 60, days7: 3 };
  const pair = [ad({ id: "1", ...spent }), ad({ id: "2", ...spent })];
  const other = ad({ id: "3", adsetId: "8102", spend: 100, leads: 5 });
  const losing = set({ spend: 120, spend7: 120, days7: 3 });
  const fine = set({ id: "8102", name: "Other", spend: 100, leads: 5 });
  const f = (over: Partial<AccountFacts> = {}) => facts({ ads: [...pair, other], adsets: [losing, fine], ...over });

  it("pauses an ad set whose ads together spent 2 × target without a lead, though no ad alone did", () => {
    const [row] = only(f(), "pause_adset");
    expect(row).toMatchObject({ level: "adset", objectId: "8101", objectName: "Set", proposed: { type: "pause", objectType: "adset" } });
    expect(row.snapshot).toMatchObject({ spend: 120, leads: 0, cpl: null, ads: 2, deliveryDays: 5, basis: "target", target: 50, reasons: ["no_leads"], effect: { kind: "saves", amount: 40 }, stake: 40 });
    expect(only(f({ adsets: [set({ spend: 99.99 }), fine] }), "pause_adset")).toHaveLength(0);
  });

  it("with leads: 3 × target spent at a cost per lead of 2 × target", () => {
    expect(only(f({ adsets: [set({ spend: 200, leads: 2 }), fine] }), "pause_adset")[0].snapshot).toMatchObject({ cpl: 100, reasons: ["cpl_high"] });
    expect(only(f({ adsets: [set({ spend: 199, leads: 2 }), fine] }), "pause_adset")).toHaveLength(0);
    expect(only(f({ adsets: [set({ spend: 149, leads: 1 }), fine] }), "pause_adset")).toHaveLength(0);
  });

  it("waits for 3 delivery days and 3 quiet days", () => {
    expect(only(f({ adsets: [{ ...losing, deliveryDays: 2 }, fine] }), "pause_adset")).toHaveLength(0);
    expect(only(f({ adsets: [{ ...losing, changedDaysAgo: 2.9 }, fine] }), "pause_adset")).toHaveLength(0);
    expect(only(f({ adsets: [{ ...losing, changedDaysAgo: 3 }, fine] }), "pause_adset")).toHaveLength(1);
  });

  it("only while the campaign keeps another ad set with a running ad", () => {
    expect(only(f({ adsets: [losing] }), "pause_adset")).toHaveLength(0);
    expect(only(f({ adsets: [losing, { ...fine, campaignId: "9002" }] }), "pause_adset")).toHaveLength(0);
    expect(only(f({ ads: [...pair, { ...other, active: false }] }), "pause_adset")).toHaveLength(0);
  });

  it("never stops a whole campaign: when every ad set loses, the best one stays and its ads are judged one by one", () => {
    const rows = recommend(
      "1001",
      f({
        ads: [...pair, ad({ id: "3", adsetId: "8102", spend: 300, leads: 1 }), ad({ id: "4", adsetId: "8102", spend: 1 })],
        adsets: [losing, set({ id: "8102", spend: 301, leads: 1 })],
      }),
    );
    expect(rows.map((r) => [r.kind, r.objectId])).toEqual([["pause_adset", "8101"], ["pause_ad", "3"]]);
  });

  it("an ad set of one ad is that ad's card", () => {
    expect(recommend("1001", f({ ads: [ad({ id: "1", spend: 120 }), other] })).map((r) => [r.kind, r.objectId])).toEqual([["pause_ad", "1"]]);
  });

  it("takes every card of its ads and of its own budget with it", () => {
    const ads = [
      ad({ id: "1", spend: 300 }),
      ad({ id: "2", spend: 300, tired: true }),
      ad({ id: "4", active: false, rejected: true }),
      ad({ id: "5", active: false, spare: true }),
      other,
    ];
    const good = holder({ type: "adset", id: "8101", spend7: 300, leads7: 10 });
    for (const budget of [good, { ...good, leads7: 0 }]) {
      expect(recommend("1001", facts({ ads, adsets: [set({ spend: 600 }), fine], budgets: [budget] })).map((r) => r.kind)).toEqual(["pause_adset"]);
    }
  });
});

describe("cut_budget", () => {
  it("cuts at 7-day CPL ≥ 1.5 × target with spend ≥ 3 × target, by the step rounded toward the old budget", () => {
    const [row] = only(facts({ budgets: [holder({ spend7: 150, leads7: 2, daily: 99 })] }), "cut_budget");
    expect(row.proposed).toEqual({ type: "budget", objectType: "campaign", before: 99, after: 80 });
    expect(only(facts({ budgets: [holder({ spend7: 149, leads7: 1 })] }), "cut_budget")).toHaveLength(0);
    expect(only(facts({ budgets: [holder({ spend7: 150, leads7: 3 })] }), "cut_budget")).toHaveLength(0);
  });

  it("waits its quiet days: the same 7 days would cut it again every day", () => {
    const dear = { spend7: 300, leads7: 0 };
    expect(only(facts({ budgets: [holder({ ...dear, changedDaysAgo: 2.9 })] }), "cut_budget")).toHaveLength(0);
    expect(only(facts({ budgets: [holder({ ...dear, changedDaysAgo: 3 })] }), "cut_budget")).toHaveLength(1);
  });

  it("never proposes a cut that changes nothing (1 unit is the floor)", () => {
    expect(only(facts({ budgets: [holder({ spend7: 200, leads7: 0, daily: 1 })] }), "cut_budget")).toHaveLength(0);
  });
});

describe("scale_budget", () => {
  const good = holder({ spend7: 300, leads7: 10, daysNearBudget: 4 });
  it("scales at CPL ≤ 0.8 × target with ≥ 5 leads on ≥ 4 full days", () => {
    expect(only(facts({ budgets: [good] }), "scale_budget")[0].proposed).toEqual({ type: "budget", objectType: "campaign", before: 100, after: 120 });
    expect(only(facts({ budgets: [holder({ spend7: 300, leads7: 4 })] }), "scale_budget")).toHaveLength(0);
    expect(only(facts({ budgets: [holder({ ...good, daysNearBudget: 3 })] }), "scale_budget")).toHaveLength(0);
    // CPL 41 > 40.
    expect(only(facts({ budgets: [holder({ ...good, spend7: 410 })] }), "scale_budget")).toHaveLength(0);
  });

  it("waits 3 days after the last budget change", () => {
    expect(only(facts({ budgets: [holder({ ...good, changedDaysAgo: 1 })] }), "scale_budget")).toHaveLength(0);
  });

  it("never goes above the daily cap left, and drops the proposal when no room is left", () => {
    expect(only(facts({ dailyCap: 160, budgetsTotal: 150, budgets: [good] }), "scale_budget")[0].proposed).toMatchObject({ after: 110 });
    expect(only(facts({ dailyCap: 150, budgetsTotal: 150, budgets: [good] }), "scale_budget")).toHaveLength(0);
  });

  it("several raises together stay within the cap: all of them may be accepted", () => {
    const rows = only(facts({ dailyCap: 500, budgetsTotal: 485, budgets: [holder(), holder({ id: "9002" })] }), "scale_budget");
    expect(rows.map((r) => [r.objectId, r.proposed])).toEqual([["9001", { type: "budget", objectType: "campaign", before: 100, after: 115 }]]);
    const split = only(facts({ dailyCap: 515, budgetsTotal: 485, budgets: [holder(), holder({ id: "9002" })] }), "scale_budget");
    expect(split.map((r) => (r.proposed as { after: number }).after)).toEqual([120, 110]);
  });

  it("waits for today's sync, also without a cap: leads keep coming while spend does not", () => {
    expect(only(facts({ todaySpend: null, budgets: [holder()] }), "scale_budget")).toHaveLength(0);
  });

  it("stays within what the week may still take, today's rest and every full day until Monday", () => {
    // Wednesday, 60 % of 1,000 spent, 50 of it today: 400 left for the rest of today and 4 days, 90 a day.
    expect(weekRoom(1000, 600, 50, 4)).toBe(90);
    // Sunday: only the rest of today counts, whatever was spent today, but the budgets go on after Monday.
    expect(weekRoom(1000, 950, 50, 0)).toBe(100);
    expect(weekRoom(1000, 900, 100, 0)).toBeCloseTo(1000 / 7);
    // Today already took more than a day may: the days after it decide; and over the cap nothing is left.
    expect(weekRoom(1000, 800, 300, 4)).toBe(50);
    expect([weekRoom(1000, 1001, 10, 0), weekRoom(1000, 1001, 10, 3)]).toEqual([0, 0]);
    // As the budgets are spent day by day, the room never lets the week pass its cap.
    for (const [cap, spent, today, days] of [[1000, 600, 50, 4], [1000, 800, 300, 4], [700, 0, 0, 6], [500, 499, 499, 0]] as const) {
      const room = weekRoom(cap, spent, today, days);
      expect(spent + Math.max(0, room - today) + days * room).toBeLessThanOrEqual(cap + 1e-9);
    }
    const wednesday = { weeklyCap: 1000, weekSpend: 600, daysLeft: 4, budgets: [good] };
    expect(only(facts({ ...wednesday, todaySpend: 50 }), "scale_budget")).toHaveLength(0);
    expect(only(facts({ ...wednesday, weekSpend: 480, todaySpend: 50 }), "scale_budget")[0].proposed).toMatchObject({ after: 114 });
    expect(only(facts({ ...wednesday, weekSpend: 100, todaySpend: 50 }), "scale_budget")[0].proposed).toMatchObject({ after: 120 });
    // Not synced today, or a budget not read: nobody knows.
    expect(only(facts({ ...wednesday, weekSpend: 100, todaySpend: null }), "scale_budget")).toHaveLength(0);
    expect(only(facts({ ...wednesday, weekSpend: 100, todaySpend: 50, budgetsKnown: false }), "scale_budget")).toHaveLength(0);
  });

  it("never raises above a seventh of the weekly cap, on Sunday as on Monday", () => {
    const week = { weeklyCap: 700, budgets: [good] };
    expect(only(facts({ ...week, weekSpend: 620, todaySpend: 60, daysLeft: 0 }), "scale_budget")).toEqual([]);
    expect(only(facts({ ...week, weekSpend: 0, todaySpend: 0, daysLeft: 6 }), "scale_budget")).toEqual([]);
    expect(only(facts({ ...week, weeklyCap: 770, weekSpend: 620, todaySpend: 60, daysLeft: 0 }), "scale_budget")[0].proposed).toMatchObject({ after: 110 });
  });

  it("is blocked by the weekly ceiling, which shows instead", () => {
    const f = facts({ weeklyCap: 1000, weekSpend: 900, budgets: [good] });
    expect(kinds(f)).toEqual(["spend_ceiling"]);
    expect(kinds({ ...f, weekSpend: 899 })).toEqual(["scale_budget"]);
  });
});

describe("account-level kinds", () => {
  it("fix_nurture: median first contact above 5 min, or 3 leads waiting over 24 h", () => {
    expect(only(facts({ medianContactMinutes: 5 }), "fix_nurture")).toHaveLength(0);
    expect(only(facts({ medianContactMinutes: 5.5 }), "fix_nurture")[0].proposed).toEqual({ type: "link", href: "/leads?view=uncontacted" });
    expect(only(facts({ uncontactedOver24h: 2 }), "fix_nurture")).toHaveLength(0);
    expect(only(facts({ uncontactedOver24h: 3 }), "fix_nurture")).toHaveLength(1);
  });

  it("refresh_creative for a tired active ad, linked to the generator with it as reference", () => {
    expect(only(facts({ ads: [ad({ tired: true, spend: 10, leads: 2 })] }), "refresh_creative")[0].proposed).toEqual({ type: "link", href: "/generator/new?winner=7101&refresh=1" });
    expect(only(facts({ ads: [ad({ tired: true, active: false })] }), "refresh_creative")).toHaveLength(0);
  });

  it("one card per ad: a tired ad to pause is not refreshed as well", () => {
    expect(kinds(facts({ ads: [ad({ spend: 200, tired: true })] }))).toEqual(["pause_ad"]);
  });

  it("swap_creative turns on a ready ad of the same ad set, each once; the rest are refreshed", () => {
    const tired = { tired: true, spend: 140, leads: 4, spend7: 70, days7: 7, frequency: 3.4 };
    const f = facts({ ads: [ad({ id: "1", name: "Old", ...tired }), ad({ id: "2", ...tired }), ad({ id: "3", name: "New", active: false, spare: true }), ad({ id: "4", adsetId: "8102", active: false, spare: true })] });
    const [swap, refresh, ...rest] = recommend("1001", f);
    expect(rest).toEqual([]);
    expect(swap).toMatchObject({ kind: "swap_creative", level: "ad", objectId: "3", objectName: "New", proposed: { type: "resume", objectType: "ad" } });
    expect(swap.snapshot).toMatchObject({ tired: { id: "1", name: "Old" }, frequency: 3.4, spend: 140, leads: 4, reasons: ["tired_swap"], effect: { kind: "tired", amount: 10 }, stake: 10 });
    expect(refresh).toMatchObject({ kind: "refresh_creative", objectId: "2" });
  });

  it("a tired ad waits 3 days after another ad beside it was switched on", () => {
    expect(kinds(facts({ ads: [ad({ tired: true, freshAdDaysAgo: 2.9 })] }))).toEqual([]);
    expect(kinds(facts({ ads: [ad({ tired: true, freshAdDaysAgo: 3 })] }))).toEqual(["refresh_creative"]);
  });

  it("fix_rejected links to the ad Meta rejected", () => {
    expect(only(facts({ ads: [ad({ active: false, rejected: true })] }), "fix_rejected")[0]).toMatchObject({ objectId: "7101", proposed: { type: "link", href: "/ads/7101" }, snapshot: { reasons: ["rejected"] } });
    expect(only(facts({ ads: [ad()] }), "fix_rejected")).toHaveLength(0);
  });

  it("more_ads only in the print phase with fewer than 3 spending ads", () => {
    const spending = [ad({ id: "1", spend: 10, leads: 1 }), ad({ id: "2", spend: 10, leads: 1 })];
    const print = { spend14: 400, leads14: 10 };
    const [more, ...rest] = only(facts({ ...print, ads: spending }), "more_ads");
    expect(rest).toEqual([]);
    expect(more.proposed).toEqual({ type: "link", href: `/generator/new?account=${more.objectId}&goal=leads` });
    expect(only(facts({ ...print, ads: [...spending, ad({ id: "3", spend: 5, leads: 1 })] }), "more_ads")).toHaveLength(0);
    expect(only(facts({ ...print, ads: spending, spend14: 600 }), "more_ads")).toHaveLength(0);
  });

  it("new_test without a test this week and with 2 active ads; hook when CTR fell, else offer; next variable after 4 failures", () => {
    const two = [ad({ id: "1" }), ad({ id: "2" })];
    expect(only(facts({ ads: two }), "new_test")).toHaveLength(0);
    expect(only(facts({ testThisWeek: false, ads: [ad()] }), "new_test")).toHaveLength(0);
    expect(only(facts({ testThisWeek: false, ads: two }), "new_test")[0].snapshot.variable).toBe("offer");
    expect(only(facts({ testThisWeek: false, ads: two, ctr7: 0.0159 }), "new_test")[0].snapshot.variable).toBe("hook");
    expect(only(facts({ testThisWeek: false, ads: two, ctr7: 0.016 }), "new_test")[0].snapshot.variable).toBe("offer");
    expect(only(facts({ testThisWeek: false, ads: [ad(), ad({ id: "2", otherGoal: true })] }), "new_test")).toHaveLength(0);
    const [row] = only(facts({ testThisWeek: false, ads: two, ctr7: 0.01, failedTests: { hook: 4 } }), "new_test");
    expect(row.snapshot.variable).toBe("callout");
    expect(row.proposed).toEqual({ type: "link", href: "/manager?tab=tests&account=1001&variable=callout" });
  });
});

describe("recommend", () => {
  it("without a target judges against the account's 30-day average from 5 leads up, and says so", () => {
    const f = facts({ target: null, spend30: 240, leads30: 5, ads: [ad({ spend: 96 })] });
    const [row] = recommend("1001", f);
    expect(row).toMatchObject({ kind: "pause_ad", snapshot: { basis: "average", average: 48, target: null } });
    expect(recommend("1001", { ...f, ads: [ad({ spend: 95 })] })).toEqual([]);
    expect(recommend("1001", { ...f, leads30: 4 })).toEqual([]);
    expect(recommend("1001", { ...f, target: 50 })).toEqual([]);
    expect(recommend("1001", { ...f, target: 48 })[0].snapshot).toMatchObject({ basis: "target", target: 48 });
    expect(recommend("1001", { ...f, target: 48 })[0].snapshot).not.toHaveProperty("average");
  });

  it("without a target cuts, but proposes nothing that spends more", () => {
    const over = { target: null, spend30: 1000, leads30: 20, spend14: 400, leads14: 10, ads: [ad({ spend: 10, leads: 1 })] };
    expect(kinds(facts({ ...over, budgets: [holder({ spend7: 150, leads7: 2 })] }))).toEqual(["cut_budget"]);
    expect(kinds(facts({ ...over, budgets: [holder()] }))).toEqual([]);
    expect(kinds(facts({ ...over, target: 50, budgets: [holder()] }))).toEqual(["scale_budget", "more_ads"]);
  });

  it("without a target or an average keeps to what needs no cost", () => {
    const ads = [ad({ id: "1", spend: 500 }), ad({ id: "2", tired: true }), ad({ id: "3", active: false, rejected: true })];
    const f = facts({ target: null, spend30: 500, leads30: 0, testThisWeek: false, uncontactedOver24h: 3, ads, budgets: [holder({ spend7: 500, leads7: 0 })] });
    expect(kinds(f)).toEqual(["fix_rejected", "fix_nurture", "refresh_creative"]);
    expect(recommend("1001", f)[0].snapshot.basis).toBeNull();
  });

  it("orders safety, then more, better, new, with priorities 1..n", () => {
    const rows = recommend(
      "1001",
      facts({ testThisWeek: false, medianContactMinutes: 30, ads: [ad({ id: "1", spend: 10, leads: 1, tired: true }), ad({ id: "2", spend: 200 })], budgets: [holder({ spend7: 300, leads7: 1 })] }),
    );
    expect(rows.map((r) => r.kind)).toEqual(["pause_ad", "cut_budget", "fix_nurture", "refresh_creative", "new_test"]);
    expect(rows.map((r) => r.priority)).toEqual([1, 2, 3, 4, 5]);
  });

  it("follows the team's thresholds", () => {
    const rules = managerRulesSchema.parse({ pauseNoLeadsSpend: 1 });
    expect(kinds(facts({ ads: [ad({ spend: 50 })] }), rules)).toContain("pause_ad");
  });
});

describe("expected effects", () => {
  const snapshot = (f: AccountFacts) => recommend("1001", f)[0].snapshot;
  it("a pause saves what a day of delivery cost in the last 7 days; nothing when it spent nothing in them", () => {
    expect(snapshot(facts({ ads: [ad({ spend: 200, spend7: 121, days7: 3 })] }))).toMatchObject({ effect: { kind: "saves", amount: 40 }, stake: 40 });
    expect(snapshot(facts({ ads: [ad({ spend: 200, spend7: 10, days7: 4 })] })).effect).toEqual({ kind: "saves", amount: 2.5 });
    const quiet = snapshot(facts({ ads: [ad({ spend: 200 })] }));
    expect(quiet).not.toHaveProperty("effect");
    expect(quiet).not.toHaveProperty("stake");
  });

  it("a cut saves only what is spent above the new budget", () => {
    const cut = (spend7: number, days7: number) => snapshot(facts({ budgets: [holder({ spend7, days7, leads7: 0 })] }));
    expect(cut(700, 7)).toMatchObject({ budgetAfter: 80, effect: { kind: "saves", amount: 20 }, stake: 20 });
    expect(cut(630, 7).effect).toEqual({ kind: "saves", amount: 10 });
    expect(cut(210, 3)).not.toHaveProperty("effect");
  });

  it("a raise brings leads at the cost of the last 7 days, for the share of the budget that is spent", () => {
    const raise = (over: Partial<BudgetFact>) => snapshot(facts({ budgets: [holder(over)] }));
    // 20 more a day, 140 a week, at 35 a lead.
    expect(raise({ spend7: 700, leads7: 20 })).toMatchObject({ effect: { kind: "leads", leads: 4, cpl: 35 }, stake: 20 });
    // Half of the budget spent: half of the leads.
    expect(raise({ spend7: 350, leads7: 10 }).effect).toEqual({ kind: "leads", leads: 2, cpl: 35 });
    // Less than half a lead a week is no promise.
    expect(raise({ daily: 5, spend7: 175, leads7: 5, days7: 7 })).not.toHaveProperty("effect");
  });

  it("waiting leads cost the 30-day average each", () => {
    expect(snapshot(facts({ uncontactedOver24h: 3 })).effect).toEqual({ kind: "waiting", amount: 120 });
    expect(snapshot(facts({ uncontactedOver24h: 0, medianContactMinutes: 30 }))).not.toHaveProperty("effect");
    expect(snapshot(facts({ uncontactedOver24h: 3, spend30: 0 }))).not.toHaveProperty("effect");
  });
});

describe("byStake", () => {
  const row = (id: string, kind: "pause_ad" | "cut_budget" | "fix_nurture", priority: number, stake?: number, currency = "PLN") => ({ id, kind, priority, snapshot: { currency, stake } });
  it("puts most money first, then the engine's order; currencies one after another, cards without an amount last", () => {
    const rows = [row("a", "fix_nurture", 1), row("b", "cut_budget", 2, 20), row("c", "pause_ad", 3, 20), row("d", "pause_ad", 1, 40), row("e", "pause_ad", 1, 900, "HUF"), row("f", "pause_ad", 2)];
    expect(byStake(rows, ["PLN", "HUF"]).map((r) => r.id)).toEqual(["d", "c", "b", "e", "f", "a"]);
    expect(byStake(rows, ["HUF", "PLN"]).map((r) => r.id)).toEqual(["e", "d", "c", "b", "f", "a"]);
  });
});

describe("helpers", () => {
  it("budgetStep never exceeds the step and never goes below 1 unit", () => {
    expect(budgetStep(150, 20, 1)).toBe(180);
    expect(budgetStep(99, 20, 1)).toBe(118);
    expect(budgetStep(99, 20, -1)).toBe(80);
    expect(budgetStep(1, 20, -1)).toBe(1);
    expect(budgetStep(3, 20, -1)).toBe(3);
  });

  it("phase: track without a target or leads, lose above target, print at target with 5 leads", () => {
    expect(accountPhase({ target: null, spend14: 100, leads14: 5, leads30: 5 })).toBe("track");
    expect(accountPhase({ target: 50, spend14: 100, leads14: 0, leads30: 0 })).toBe("track");
    expect(accountPhase({ target: 50, spend14: 255, leads14: 5, leads30: 6 })).toBe("lose");
    expect(accountPhase({ target: 50, spend14: 100, leads14: 0, leads30: 3 })).toBe("lose");
    expect(accountPhase({ target: 50, spend14: 250, leads14: 5, leads30: 6 })).toBe("print");
    expect(accountPhase({ target: 50, spend14: 100, leads14: 4, leads30: 6 })).toBe("track");
  });

  it("hormozi: max CAC is half the 30-day profit, max CPL is that times the close rate", () => {
    expect(hormozi(1000, 10)).toEqual({ maxCac: 500, maxCpl: 50 });
    expect(hormozi(1000, null)).toEqual({ maxCac: 500, maxCpl: null });
    expect(hormozi(null, 10)).toBeNull();
    expect(hormozi(0, 10)).toBeNull();
  });

  it("nextVariable moves on after 4 tests without a winner, in order, wrapping", () => {
    expect(nextVariable("hook", { hook: 3 })).toBe("hook");
    expect(nextVariable("hook", { hook: 4, callout: 4 })).toBe("offer");
    expect(nextVariable("audience", { audience: 4 })).toBe("hook");
  });

  it("rules outside their ranges are refused", () => {
    expect(managerRulesSchema.safeParse({ stepPct: 4 }).success).toBe(false);
    expect(managerRulesSchema.safeParse({ scaleCpl: 1.1 }).success).toBe(false);
    expect(managerRulesSchema.safeParse({ minDeliveryDays: 1.5 }).success).toBe(false);
  });

  it("the AI's answer is capped and whitespace-folded; numbers in it are never read", () => {
    const parsed = explanationSchema.parse({ focus: `a\n\n${"x".repeat(500)}`, items: [{ id: "1", text: "y".repeat(400) }] });
    expect(parsed.focus).toHaveLength(400);
    expect(parsed.focus.startsWith("a x")).toBe(true);
    expect(parsed.items[0].text).toHaveLength(300);
    // As the database takes them, an emoji on the limit whole or gone.
    expect(explanationSchema.parse({ focus: "a\0b", items: [{ id: "1", text: `${"y".repeat(299)}🔥` }] })).toEqual({ focus: "ab", items: [{ id: "1", text: "y".repeat(299) }] });
    expect(explanationSchema.safeParse({ focus: 1, items: [] }).success).toBe(false);
  });
});
