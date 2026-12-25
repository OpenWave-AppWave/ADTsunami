import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import { EXPLAINED, needsPeriod, parseStats, STAT_KEYS, STAT_SETS, statsCookie } from "./tree-stats";

describe("the remembered statistics", () => {
  it("reads back what was picked, in the order it is shown, also when nothing is", () => {
    expect(parseStats(statsCookie(["hookRate", "spend", "verdict"]))).toEqual(["spend", "verdict", "hookRate"]);
    expect(parseStats(statsCookie(STAT_KEYS))).toEqual(STAT_KEYS);
    expect(parseStats(statsCookie([]))).toEqual([]);
  });

  it("drops what is not a statistic, and falls back to the basic set without any", () => {
    expect(parseStats("cpm.__proto__.cpm.constructor.spend;drop")).toEqual(["cpm"]);
    for (const rubbish of [undefined, "", "...", "toString", "%27%3B", "x".repeat(5000)]) expect(parseStats(rubbish), String(rubbish).slice(0, 20)).toEqual(STAT_SETS.basic);
  });

  it("keeps every ready set in the order it is shown, so the pressed one is recognised", () => {
    for (const set of Object.values(STAT_SETS)) expect(parseStats(statsCookie(set))).toEqual(set);
  });

  it("leaves a pick from before as it is, while the basic set has the new figures", () => {
    const before = ["spend", "leads", "cpl", "maxCpl", "verdict", "qualified", "results", "impressions", "cpm", "linkClicks", "linkCtr", "costPerLinkClick"] as const;
    expect(parseStats(before.join("."))).toEqual(before);
    expect(parseStats(undefined)).toEqual(expect.arrayContaining(["reach", "frequency", "uniqueOutboundCtr", "roasMeta", "roasLeads"]));
  });
});

it("needs Meta's figures of a period only when one of them is shown", () => {
  expect([STAT_SETS.basic, STAT_SETS.clicks, STAT_SETS.video, STAT_SETS.sales].map((set) => needsPeriod(set))).toEqual([true, false, false, false]);
  expect(needsPeriod(["spend", "frequency"])).toBe(true);
});

it("every explained word has its sentence", () => {
  expect(Object.keys(en.campaigns.stats.help).sort()).toEqual([...EXPLAINED].sort());
});
