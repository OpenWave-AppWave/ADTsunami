import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import { EXPLAINED, needsPeriod, onPhone, parseStats, STAT_KEYS, STAT_SETS, statsCookie } from "./tree-stats";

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

  it("leaves a pick from before as it is, also the former basic set, and starts with ten, six of them on a phone", () => {
    const before = ["spend", "leads", "cpl", "maxCpl", "verdict", "qualified", "roasLeads", "roasMeta", "results", "impressions", "reach", "frequency", "cpm", "linkClicks", "linkCtr", "costPerLinkClick", "uniqueOutboundCtr"] as const;
    expect(parseStats(before.join("."))).toEqual(before);
    const six = ["spend", "leads", "cpl", "maxCpl", "verdict", "qualified"] as const;
    const basic = parseStats(undefined);
    expect(basic).toEqual([...six, "roasLeads", "roasMeta", "reach", "frequency"]);
    expect(onPhone(basic, basic)).toEqual(six);
    // Somebody's own pick is whole there as well.
    expect(onPhone(before, before)).toEqual(before);
    expect(onPhone(["spend", "reach"], ["spend", "reach"])).toEqual(["spend", "reach"]);
    // Everything the basic set gave up is one press away.
    const sets = [...STAT_SETS.clicks, ...STAT_SETS.video, ...STAT_SETS.sales, ...STAT_SETS.basic] as string[];
    for (const key of before) expect(sets, key).toContain(key);
  });
});

it("needs Meta's figures of a period only when one of them is shown", () => {
  expect([STAT_SETS.basic, STAT_SETS.clicks, STAT_SETS.video, STAT_SETS.sales].map((set) => needsPeriod(set))).toEqual([true, true, false, false]);
  expect(needsPeriod(["spend", "frequency"])).toBe(true);
});

it("every explained word has its sentence", () => {
  expect(Object.keys(en.campaigns.stats.help).sort()).toEqual([...EXPLAINED].sort());
});
