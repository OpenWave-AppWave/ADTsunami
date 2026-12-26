import { describe, expect, it } from "vitest";
import { breakdownRow as row } from "@/test/breakdown-row";
import { NOTHING_BOUGHT } from "@/lib/stats";
import { sortBreakdown } from "./view";


describe("sortBreakdown", () => {
  const rows = [row("a", 10, 2), row("b", 30, 0), row("c", 20, 5)];

  it("sorts by a ratio and keeps rows without a value last in both directions", () => {
    expect(sortBreakdown(rows, "cpl", "asc").rows.map((r) => r.key)).toEqual(["c", "a", "b"]);
    expect(sortBreakdown(rows, "cpl", "desc").rows.map((r) => r.key)).toEqual(["a", "c", "b"]);
  });

  it("gives a row its real ROAS: none while leads were won and none has an amount, or where it is not for leads of forms", () => {
    const won = { won: 2, wonValued: 0, revenue: null };
    const own = row("a", 10, 2, { ...won, bought: { spend: 10, leads: 2, meetings: 0, qualified: 0, won: 2, revenue: null } });
    expect(sortBreakdown([own, row("b", 30, 3, { bought: NOTHING_BOUGHT })], "spend", "asc").rows).toMatchObject([{ roas: null, revenue: null, cac: 5, cpl: 5 }, { roas: null, cpl: null }]);
  });

  it("falls back to spend for an unknown column", () => {
    const sorted = sortBreakdown(rows, "drop table", "desc");
    expect(sorted.key).toBe("spend");
    expect(sorted.rows.map((r) => r.key)).toEqual(["b", "c", "a"]);
  });
});
