import { describe, expect, it } from "vitest";
import { parseStats, STAT_KEYS, STAT_SETS, statsCookie } from "./tree-stats";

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
});
