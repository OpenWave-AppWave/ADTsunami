import { describe, expect, it } from "vitest";
import { type Refs, shownAnswer, suggestedIn } from "./answer";

const refs: Refs = new Map([["c", { type: "campaign", id: "11" }], ["s1", { type: "adset", id: "21" }], ["a1", { type: "ad", id: "31" }], ["a2", { type: "ad", id: "32" }], ["a3", { type: "ad", id: "33" }]]);
const line = (wishes: unknown) => `Wstrzymaj ją.\n\nACTIONS: ${JSON.stringify(wishes)}`;

describe("the line of suggestions", () => {
  it("never shows, not even half of it, wherever the stream breaks", () => {
    for (const dressed of ["ACTIONS:", "**ACTIONS:**", "`ACTIONS:", "ACTIONS :", "- ACTIONS:"]) {
      const whole = `Drożeje.\nReklama „ACTIONS” też: AC.\n${dressed} [{"ref":"a1","action":"pause"}]`;
      for (let end = 0; end <= whole.length; end++) {
        const shown = shownAnswer(whole.slice(0, end), false);
        expect("Drożeje.\nReklama „ACTIONS” też: AC.".startsWith(shown), `${dressed} ${end}: ${shown}`).toBe(true);
      }
      expect(shownAnswer(whole, true)).toBe("Drożeje.\nReklama „ACTIONS” też: AC.");
    }
    expect(shownAnswer('Tekst.\n```json\nACTIONS: []\n```', true)).toBe("Tekst.");
    expect(shownAnswer('ACTIONS: [{"ref":"a1","action":"pause"}]', true)).toBe("");
  });

  it("holds back only what may still become it, and nothing of a whole answer", () => {
    expect(shownAnswer("Koszt rośnie.\nA", false)).toBe("Koszt rośnie.");
    expect(shownAnswer("Koszt rośnie.\nAle", false)).toBe("Koszt rośnie.\nAle");
    expect(shownAnswer("Koszt rośnie.\nA", true)).toBe("Koszt rośnie.\nA");
  });

  it("gives only objects it was shown, each once and three at most", () => {
    const pause = (ref: unknown) => ({ ref, action: "pause" });
    expect(suggestedIn(line([pause("a1")]), refs)).toEqual([{ action: "pause", type: "ad", id: "31" }]);
    // Refs nobody gave it, an id of an object, a prototype's name, other actions, and a budget no ad holds.
    expect(suggestedIn(line([pause("a999"), pause("31"), pause("__proto__"), pause("constructor"), pause(1), { ref: "a1", action: "delete" }, { ref: "a1", action: "budget" }, null, "a1"]), refs)).toEqual([]);
    expect(suggestedIn(line([pause("a1"), pause("a999"), pause("a1"), { ref: "s1", action: "budget" }, pause("a2"), pause("a3")]), refs).map((a) => a.id)).toEqual(["31", "21", "32"]);
    expect(suggestedIn(`Tekst.\n**ACTIONS:** ${JSON.stringify([pause("c")])}\n\`\`\``, refs)).toEqual([{ action: "pause", type: "campaign", id: "11" }]);
  });

  it("gives nothing when it is broken, missing or only spoken of", () => {
    for (const text of ['ACTIONS: [{"ref":"a1","action":"pau', "ACTIONS:", 'ACTIONS: {"ref":"a1","action":"pause"}', "Wstrzymaj a1.", 'Wpisz ACTIONS: [{"ref":"a1","action":"pause"}]']) expect(suggestedIn(text, refs), text).toEqual([]);
  });
});
