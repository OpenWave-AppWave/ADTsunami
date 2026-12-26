import { describe, expect, it } from "vitest";
import { DEFAULT_SCORE_RULES as rules } from "./ad-score-rules";
import { judgeSegments, niceCeil, quadrantScale, verdict, verdictBasis } from "./ad-verdict";

// Default rules: floor 2 × basis or 5 leads; Scale at CPL ≤ 0.8 × basis with 3 leads, or cost per qualified ≤ 0.8 × the
// account's with 2 qualified; Stop at CPL ≥ 1.5 × basis or no lead after 3 × basis.
const target = verdictBasis(20, { spend: 1000, leads: 10 });
const lane = (spend: number, leads: number, qualified = 0, accountCpq: number | null = null, basis = target) => verdict({ spend, leads, qualified }, basis, accountCpq, rules).lane;

describe("verdictBasis", () => {
  it("is the AI manager's target CPL when set, else the account's CPL over the period, else nothing", () => {
    expect(target).toEqual({ kind: "target", cpl: 20 });
    expect(verdictBasis(null, { spend: 314, leads: 10 })).toEqual({ kind: "average", cpl: 31.4 });
    expect(verdictBasis(0, { spend: 314, leads: 10 })).toEqual({ kind: "average", cpl: 31.4 });
    expect(verdictBasis(null, { spend: 314, leads: 0 })).toEqual({ kind: "average", cpl: null });
  });
});

describe("verdict", () => {
  it("leaves rows under the floor without a verdict, with what they still need", () => {
    expect(lane(39.99, 4)).toBe("unknown");
    expect(verdict({ spend: 30, leads: 1, qualified: 0 }, target, null, rules).reasons).toEqual([{ kind: "learning", spend: 30, leads: 1, minSpend: 40, minLeads: 5 }]);
    // Either half of the floor is enough evidence.
    expect(lane(40, 0)).toBe("watch");
    expect(lane(5, 5)).toBe("scale");
  });

  it("never judges a row without spend, however many leads it has (days not stored are no evidence)", () => {
    expect(verdict({ spend: 0, leads: 12, qualified: 4 }, target, 10, rules)).toEqual({ lane: "unknown", reasons: [{ kind: "noSpend", leads: 12 }] });
    expect(lane(0, 0)).toBe("unknown");
    expect(lane(0.01, 5)).toBe("scale");
  });

  it("scales at the winner ratio of the basis, stops at the loser ratio, watches in between (thresholds included)", () => {
    expect(lane(80, 5)).toBe("scale");
    expect(lane(80.01, 5)).toBe("watch");
    expect(lane(149.99, 5)).toBe("watch");
    expect(lane(150, 5)).toBe("stop");
  });

  it("stops a row without a lead only after the no-lead spend", () => {
    expect(lane(59.99, 0)).toBe("watch");
    expect(verdict({ spend: 60, leads: 0, qualified: 0 }, target, null, rules)).toEqual({ lane: "stop", reasons: [{ kind: "noLeads", spend: 60, base: 20 }] });
  });

  it("scales by cost per qualified lead even when CPL alone would stop it, with enough qualified leads", () => {
    expect(lane(200, 5, 2, 150)).toBe("scale");
    expect(lane(200, 5, 1, 150)).toBe("stop");
    expect(lane(200, 5, 2, null)).toBe("stop");
  });

  it("never judges a campaign that is not for leads, whatever it spent and however few leads it has", () => {
    const other = { lane: "unknown", reasons: [{ kind: "otherGoal" }] };
    // Nor by leads that never reach us, spent on or not.
    for (const spend of [0, 5000]) expect(verdict({ spend, leads: 0, qualified: 0, leadsUnread: true }, target, null, rules)).toEqual({ lane: "unknown", reasons: [{ kind: "leadsUnread" }] });
    expect(verdict({ spend: 5000, leads: 0, qualified: 0, otherGoal: true }, target, null, rules)).toEqual(other);
    expect(verdict({ spend: 0, leads: 2, qualified: 0, otherGoal: true }, target, null, rules)).toEqual(other);
    expect(verdict({ spend: 5, leads: 5, qualified: 0, otherGoal: true }, target, null, rules)).toEqual(other);
  });

  it("without a basis judges only rows with enough leads, and never by CPL", () => {
    const none = verdictBasis(null, { spend: 100, leads: 0 });
    expect(verdict({ spend: 500, leads: 4, qualified: 0 }, none, null, rules).reasons).toEqual([{ kind: "learning", spend: 500, leads: 4, minSpend: null, minLeads: 5 }]);
    expect(lane(500, 5, 0, null, none)).toBe("watch");
  });
});

describe("judgeSegments", () => {
  it("holds each cost per result against the average of all, only with enough spend or results", () => {
    // 900 for 30 results: 30 each.
    const judged = judgeSegments([{ key: "cheap", spend: 200, results: 14 }, { key: "dear", spend: 500, results: 10 }, { key: "close", spend: 180, results: 6 }, { key: "little", spend: 20, results: null }], rules);
    expect(judged.map((s) => [s.key, s.lane, s.change === null ? null : Number(s.change.toFixed(2))])).toEqual([["cheap", "scale", -0.52], ["dear", "stop", 0.67], ["close", "watch", 0], ["little", "unknown", null]]);
  });

  it("leaves one whose results are not known out of the average and unjudged", () => {
    const named = [{ spend: 200, results: 14 }, { spend: 500, results: 10 }];
    const judged = judgeSegments([...named, { spend: 5000, results: null, unnamed: true }], rules);
    expect(judged.slice(0, 2)).toEqual(judgeSegments(named, rules));
    expect(judged[2]).toMatchObject({ costPerResult: null, change: null, lane: "unknown" });
  });

  it("judges nothing without a result", () => {
    expect(judgeSegments([{ spend: 900, results: null }], rules)[0]).toMatchObject({ costPerResult: null, change: null, lane: "unknown" });
  });
});

describe("quadrantScale", () => {
  it("rounds axis ends up to 1, 2, 2.5 or 5 × 10^n", () => {
    expect([0, 0.7, 1, 1.01, 2.4, 3, 7, 10, 2400].map(niceCeil)).toEqual([1, 1, 1, 2, 2.5, 5, 10, 10, 2500]);
  });

  it("places judged rows as fractions, keeps room above the basis and puts rows without leads above the plot", () => {
    const scale = quadrantScale(
      [
        { key: "a", spend: 80, cpl: 16, lane: "scale" },
        { key: "b", spend: 200, cpl: null, lane: "stop" },
        { key: "c", spend: 900, cpl: 2, lane: "unknown" },
      ],
      20,
    );
    expect(scale).toMatchObject({ maxSpend: 200, maxCpl: 50, target: 0.4 });
    expect(scale.points).toEqual([
      { key: "a", spend: 80, cpl: 16, lane: "scale", x: 0.4, y: 0.32 },
      { key: "b", spend: 200, cpl: null, lane: "stop", x: 1, y: null },
    ]);
    expect(quadrantScale([], null)).toMatchObject({ maxSpend: 1, maxCpl: 1, target: null, points: [] });
  });
});

it("says first what no other period would change: another goal, then missing days, missing leads, and last that the ad was changed", () => {
  const why = (over: Partial<Parameters<typeof verdict>[0]>) => {
    const { lane, reasons } = verdict({ spend: 100, leads: 1, qualified: 0, ...over }, target, null, rules);
    return [lane, reasons[0].kind];
  };
  const changedOn = "2026-12-10";
  expect(why({ changedOn, leadsUnread: true, daysMissing: true, otherGoal: true })).toEqual(["unknown", "otherGoal"]);
  expect(why({ changedOn, leadsUnread: true, daysMissing: true })).toEqual(["unknown", "daysMissing"]);
  expect(why({ changedOn, leadsUnread: true })).toEqual(["unknown", "leadsUnread"]);
  expect(why({ changedOn })).toEqual(["unknown", "changed"]);
  // Cheap enough to be judged without the leads it may lack: its sums are of two ads all the same.
  const cheap = { spend: 50, leads: 5, qualified: 0, leadsUnread: true };
  expect(verdict(cheap, target, null, rules).lane).toBe("scale");
  expect(verdict({ ...cheap, changedOn }, target, null, rules)).toEqual({ lane: "unknown", reasons: [{ kind: "changed", on: changedOn }] });
  expect(why({})).toEqual(["stop", "cpl"]);
});
