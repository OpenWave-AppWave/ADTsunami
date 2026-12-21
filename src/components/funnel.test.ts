// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { describe, expect, it } from "vitest";
import { funnelRows } from "./funnel";

describe("funnelRows", () => {
  it("gives each step its share of the first, its conversion from the one before and the drop", () => {
    const [leads, met, won] = funnelRows([{ count: 120 }, { count: 30 }, { count: 6 }]);
    expect(leads).toMatchObject({ share: 1, step: null, dropped: 0, width: 1 });
    expect(met).toMatchObject({ share: 0.25, step: 0.25, dropped: 90, width: 0.25 });
    expect(won).toMatchObject({ share: 0.05, step: 0.2, dropped: 24 });
  });
  it("has no conversion after an empty step and never a negative drop (counts need not nest)", () => {
    const [, empty, later] = funnelRows([{ count: 10 }, { count: 0 }, { count: 4 }]);
    expect(empty).toMatchObject({ step: 0, dropped: 10 });
    expect(later).toMatchObject({ step: null, dropped: 0, share: 0.4 });
  });
  it("caps the band at the first step's width", () => {
    expect(funnelRows([{ count: 2 }, { count: 5 }])[1]).toMatchObject({ share: 2.5, width: 1 });
  });
  it("is all zero without leads", () => {
    expect(funnelRows([{ count: 0 }, { count: 0 }])[1]).toMatchObject({ share: 0, step: null, width: 0 });
  });
});
