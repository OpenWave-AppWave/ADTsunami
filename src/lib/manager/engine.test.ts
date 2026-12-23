import { describe, expect, it } from "vitest";
import { type AccountFacts, type AdFact, accountPhase, type BudgetFact, budgetStep, DEFAULT_MANAGER_RULES, explanationSchema, hormozi, managerRulesSchema, nextVariable, recommend, weekRoom } from "./engine";

const ad = (over: Partial<AdFact> = {}): AdFact => ({ id: "7101", name: "Ad", active: true, spend: 0, leads: 0, deliveryDays: 5, adsetChangedDaysAgo: null, tired: false, ...over });
const holder = (over: Partial<BudgetFact> = {}): BudgetFact => ({ type: "campaign", id: "9001", name: "Camp", daily: 100, spend7: 300, leads7: 10, daysNearBudget: 5, changedDaysAgo: null, ...over });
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
  leads30: 20,
  weekSpend: 0,
  todaySpend: 0,
  daysLeft: 0,
  budgetsTotal: 100,
  budgetsKnown: true,
  ads: [],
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

describe("cut_budget", () => {
  it("cuts at 7-day CPL ≥ 1.5 × target with spend ≥ 3 × target, by the step rounded toward the old budget", () => {
    const [row] = only(facts({ budgets: [holder({ spend7: 150, leads7: 2, daily: 99 })] }), "cut_budget");
    expect(row.proposed).toEqual({ type: "budget", objectType: "campaign", before: 99, after: 80 });
    expect(only(facts({ budgets: [holder({ spend7: 149, leads7: 1 })] }), "cut_budget")).toHaveLength(0);
    expect(only(facts({ budgets: [holder({ spend7: 150, leads7: 3 })] }), "cut_budget")).toHaveLength(0);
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

  it("stays within what the week may still take, today's rest and every full day until Monday", () => {
    // Wednesday, 60 % of 1,000 spent, 50 of it today: 400 left for the rest of today and 4 days, 90 a day.
    expect(weekRoom(1000, 600, 50, 4)).toBe(90);
    // Sunday: only the rest of today counts, whatever was spent today.
    expect(weekRoom(1000, 900, 100, 0)).toBe(200);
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

  it("more_ads only in the print phase with fewer than 3 spending ads", () => {
    const spending = [ad({ id: "1", spend: 10, leads: 1 }), ad({ id: "2", spend: 10, leads: 1 })];
    const print = { spend14: 400, leads14: 10 };
    expect(only(facts({ ...print, ads: spending }), "more_ads")).toHaveLength(1);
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
    const [row] = only(facts({ testThisWeek: false, ads: two, ctr7: 0.01, failedTests: { hook: 4 } }), "new_test");
    expect(row.snapshot.variable).toBe("callout");
    expect(row.proposed).toEqual({ type: "link", href: "/manager?tab=tests&account=1001&variable=callout" });
  });
});

describe("recommend", () => {
  it("needs a target CPL", () => {
    expect(recommend("1001", facts({ target: null, ads: [ad({ spend: 500 })] }))).toEqual([]);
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
    expect(explanationSchema.safeParse({ focus: 1, items: [] }).success).toBe(false);
  });
});
