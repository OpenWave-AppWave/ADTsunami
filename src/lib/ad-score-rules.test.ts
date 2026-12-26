import { describe, expect, it } from "vitest";
import { type AdFigures, classifyAd, DEFAULT_SCORE_RULES as RULES, improvement, scoreRulesSchema } from "@/lib/ad-score-rules";

// Account average CPL 61 and cost per qualified 122 (defaults: enough data from 122 spend or 5 leads).
const BASE = { cpl: 61, cpq: 122 };
const ad = (f: Partial<AdFigures>): AdFigures => ({ spend: 0, leads: 0, qualified: 0, frequency: null, ctrRecent: null, ctrBefore: null, cplRecent: null, cplBefore: null, ...f });

describe("classifyAd", () => {
  it("needs spend of 2 × the account CPL or 5 leads before any badge", () => {
    expect(classifyAd(ad({ spend: 121.99, leads: 4 }), BASE, RULES)).toMatchObject({ badge: "learning", tired: false, reasons: [{ kind: "learning", spend: 121.99, leads: 4, minSpend: 122, minLeads: 5 }] });
    expect(classifyAd(ad({ spend: 122, leads: 2 }), BASE, RULES).badge).toBe("neutral");
    // Five cheap leads are enough data whatever the spend.
    expect(classifyAd(ad({ spend: 50, leads: 5 }), BASE, RULES).badge).toBe("winner");
  });

  it("counts a value exactly on a threshold as on it (ties)", () => {
    // 0.8 × 61 = 48.8: a winner at exactly that CPL with 3 leads; a cent more is neutral.
    expect(classifyAd(ad({ spend: 146.4, leads: 3 }), BASE, RULES)).toMatchObject({ badge: "winner", reasons: [{ kind: "cpl", value: expect.closeTo(48.8), base: 61 }] });
    expect(classifyAd(ad({ spend: 146.43, leads: 3 }), BASE, RULES).badge).toBe("neutral");
    // 1.5 × 61 = 91.5: a loser at exactly that CPL.
    expect(classifyAd(ad({ spend: 183, leads: 2 }), BASE, RULES)).toMatchObject({ badge: "loser", reasons: [{ kind: "cpl", value: 91.5 }] });
    expect(classifyAd(ad({ spend: 182.9, leads: 2 }), BASE, RULES).badge).toBe("neutral");
    // No lead: a loser from 3 × 61 = 183 spend; below it, judged but neutral.
    expect(classifyAd(ad({ spend: 183 }), BASE, RULES)).toMatchObject({ badge: "loser", reasons: [{ kind: "noLeads", spend: 183, base: 61 }] });
    expect(classifyAd(ad({ spend: 182 }), BASE, RULES).badge).toBe("neutral");
  });

  it("needs 3 leads for a winner by CPL, or 2 qualified for a winner by cost per qualified lead", () => {
    expect(classifyAd(ad({ spend: 130, leads: 5 }), BASE, RULES).badge).toBe("winner");
    // CPL 40 with 2 leads (enough data from 1 × CPL): cheap but too few leads.
    expect(classifyAd(ad({ spend: 80, leads: 2 }), { cpl: 61, cpq: null }, scoreRulesSchema.parse({ minSpendMultiple: 1 })).badge).toBe("neutral");
    // CPL 65 (not cheap) but cost per qualified 65 ≤ 0.8 × 122 with 2 qualified: a winner by quality.
    expect(classifyAd(ad({ spend: 130, leads: 2, qualified: 2 }), BASE, RULES)).toMatchObject({ badge: "winner", reasons: [{ kind: "cpq", value: 65, base: 122 }] });
    // A winner by quality stays a winner even when its CPL alone (95 ≥ 1.5 × 61) makes it a loser.
    expect(classifyAd(ad({ spend: 190, leads: 2, qualified: 2 }), BASE, RULES).badge).toBe("winner");
  });

  it("makes no winner of leads without spend, by either cost", () => {
    expect(classifyAd(ad({ spend: 0, leads: 6, qualified: 3 }), BASE, RULES).badge).toBe("neutral");
    expect(classifyAd(ad({ spend: 0, leads: 6, leadsUnread: true }), BASE, RULES)).toMatchObject({ badge: "learning", reasons: [{ kind: "leadsUnread" }] });
    expect(classifyAd(ad({ spend: 0.01, leads: 6 }), BASE, RULES).badge).toBe("winner");
  });

  it("judges no ad of a campaign for another goal: neither a loser without leads nor tired by its cost per lead", () => {
    const tired = { frequency: 5, ctrRecent: 0.001, ctrBefore: 0.02, cplRecent: 200, cplBefore: 20 };
    expect(classifyAd(ad({ otherGoal: true, spend: 900, ...tired }), BASE, RULES)).toMatchObject({ badge: "learning", tired: false, reasons: [{ kind: "otherGoal" }] });
  });

  it("gives no badge without an account average (zero baseline)", () => {
    expect(classifyAd(ad({ spend: 500 }), { cpl: null, cpq: null }, RULES)).toMatchObject({ badge: "learning", reasons: [{ kind: "learning", minSpend: null }] });
    expect(classifyAd(ad({ spend: 500 }), { cpl: 0, cpq: 0 }, RULES).badge).toBe("learning");
    // Free leads (account CPL 0): enough leads, but nothing to compare a CPL with.
    expect(classifyAd(ad({ spend: 0, leads: 6 }), { cpl: 0, cpq: null }, RULES).badge).toBe("neutral");
  });

  it("stacks tired on a winner: frequency of 3 with CTR down to 0.7 × or CPL up to 1.4 × the week before", () => {
    const winner = { spend: 150, leads: 5 };
    expect(classifyAd(ad({ ...winner, frequency: 3, ctrRecent: 0.007, ctrBefore: 0.01 }), BASE, RULES)).toMatchObject({
      badge: "winner",
      tired: true,
      reasons: [{ kind: "cpl" }, { kind: "frequency", value: 3 }, { kind: "ctrDrop", recent: 0.007, before: 0.01 }],
    });
    expect(classifyAd(ad({ ...winner, frequency: 3.4, cplRecent: 42, cplBefore: 30 }), BASE, RULES)).toMatchObject({ tired: true, reasons: [{ kind: "cpl" }, { kind: "frequency" }, { kind: "cplRise" }] });
    // Frequency just under 3, CTR barely down, or no reach reading: not tired.
    expect(classifyAd(ad({ ...winner, frequency: 2.99, ctrRecent: 0.005, ctrBefore: 0.01 }), BASE, RULES).tired).toBe(false);
    expect(classifyAd(ad({ ...winner, frequency: 4, ctrRecent: 0.0071, ctrBefore: 0.01 }), BASE, RULES).tired).toBe(false);
    expect(classifyAd(ad({ ...winner, ctrRecent: 0.001, ctrBefore: 0.01 }), BASE, RULES).tired).toBe(false);
    // An ad still without enough data is never called tired.
    expect(classifyAd(ad({ spend: 10, leads: 1, frequency: 5, ctrRecent: 0.001, ctrBefore: 0.01 }), BASE, RULES)).toMatchObject({ badge: "learning", tired: false });
  });

  it("follows the team's rules", () => {
    const rules = scoreRulesSchema.parse({ minLeads: 2, winnerRatio: 0.5, winnerMinLeads: 2 });
    expect(classifyAd(ad({ spend: 60, leads: 2 }), BASE, rules).badge).toBe("winner");
    expect(classifyAd(ad({ spend: 70, leads: 2 }), BASE, rules).badge).toBe("neutral");
    expect(scoreRulesSchema.safeParse({ windowDays: 10 }).success).toBe(false);
    expect(scoreRulesSchema.safeParse({ winnerRatio: 1.2 }).success).toBe(false);
  });
});

describe("improvement", () => {
  it("is the larger saving against the account, by CPL or by cost per qualified lead", () => {
    expect(improvement({ cpl: 40, baselineCpl: 50, cpq: 60, baselineCpq: 120 })).toBeCloseTo(0.5);
    expect(improvement({ cpl: 40, baselineCpl: 50, cpq: null, baselineCpq: 120 })).toBeCloseTo(0.2);
    expect(improvement({ cpl: null, baselineCpl: null, cpq: null, baselineCpq: null })).toBe(Number.NEGATIVE_INFINITY);
  });
});
