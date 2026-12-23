import { describe, expect, it } from "vitest";
import { parseTreeFilters, treeQuery } from "./ads-tree";

const TODAY = "2026-12-20";
const parse = (params: Record<string, string>) => parseTreeFilters(params, TODAY);

describe("parseTreeFilters", () => {
  it("defaults to campaigns over the last 30 days by spend, and drops invalid values back to that", () => {
    const defaults = { preset: "30d", period: { since: "2026-11-21", until: TODAY }, rangeInvalid: false, level: "campaign", campaign: null, adset: null, state: null, q: null, sort: "spend", dir: "desc", view: "table", page: 1 };
    expect(parse({})).toEqual(defaults);
    expect(parse({ period: "1y", level: "creative", campaign: "1 or 1=1", adset: "x", state: "deleted", q: " ", sort: "verdict", dir: "up", view: "gallery", page: "-3" })).toEqual(defaults);
    expect(parse({ period: "custom", since: "2026-12-10", until: "2026-12-01" })).toEqual({ ...defaults, preset: "custom", rangeInvalid: true });
  });
});

describe("treeQuery", () => {
  it("keeps only what differs from the defaults, never the page, and reads back the same", () => {
    expect(treeQuery(parse({ page: "4", sort: "spend", dir: "desc", level: "campaign" })).toString()).toBe("");
    const params = { period: "custom", since: "2026-12-01", until: "2026-12-10", level: "ad", campaign: "901", adset: "801", state: "off", q: "100% zima", sort: "hookRate", dir: "asc", view: "cards" };
    const query = treeQuery(parse(params));
    expect(Object.fromEntries(query)).toEqual(params);
    expect([...query.keys()]).toEqual(Object.keys(params));
    expect(parse(Object.fromEntries(query))).toEqual(parse(params));
  });
});
