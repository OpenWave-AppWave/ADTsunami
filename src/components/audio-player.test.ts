// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { describe, expect, it } from "vitest";
import { clock, spoken } from "./audio-player";

describe("audio player time", () => {
  it("shows a clock with hours only when needed", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(42.9)).toBe("0:42");
    expect(clock(587)).toBe("9:47");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(-3)).toBe("0:00");
  });

  it("says the time in units, leaving out empty ones", () => {
    expect(spoken(133)).toBe("2 min 13 s");
    expect(spoken(45)).toBe("45 s");
    expect(spoken(120)).toBe("2 min");
    expect(spoken(3723)).toBe("1 h 2 min 3 s");
    expect(spoken(0)).toBe("0 s");
  });
});
