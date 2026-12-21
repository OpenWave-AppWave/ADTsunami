import { describe, expect, it } from "vitest";
import { stagePath } from "./lead-parts";

const lead = (stage: Parameters<typeof stagePath>[0]["stage"], contacted = false, meeting = false) => ({
  stage,
  firstContactAt: contacted ? new Date() : null,
  meetingAt: meeting ? new Date() : null,
});

describe("stagePath", () => {
  it("places a lead on the journey by its stage", () => {
    expect(stagePath(lead("new"))).toEqual({ current: 0, exit: null });
    expect(stagePath(lead("qualified", true))).toEqual({ current: 3, exit: null });
    expect(stagePath(lead("won", true, true))).toEqual({ current: 4, exit: null });
  });

  it("places a lead that left by what happened before, with its exit", () => {
    expect(stagePath(lead("lost"))).toEqual({ current: 0, exit: "lost" });
    expect(stagePath(lead("unreachable", true))).toEqual({ current: 1, exit: "unreachable" });
    expect(stagePath(lead("disqualified", true, true))).toEqual({ current: 2, exit: "disqualified" });
    expect(stagePath(lead("no_show", true))).toEqual({ current: 2, exit: "no_show" });
  });
});
