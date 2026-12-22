import { describe, expect, it } from "vitest";
import { normalized } from "./normalized";

const FORMS = ["NFC", "NFD", "NFKC", "NFKD"] as const;

describe("normalized", () => {
  it("spells ordinary text as `normalize` does", () => {
    for (const text of ["Zażółć gęślą jaźń", "e\u0301 o\u0328\u0301", "Ｗｅｂ。com", "ไทย ลาว", "नमस्ते", "\u1ea4", "ｶﾞｷﾞ", "👩‍👩‍👧"]) for (const form of FORMS) expect(normalized(text, form)).toBe(text.normalize(form));
  });

  // Marks of different classes, the characters that become marks, joiners between them, and marks around letters.
  it.each(["\u0301\u0316", "\u0315\u0300\u0327\u0345\u05b0", "\uff9e\u0316", "\uff9f\uff9e\u0327", "\u0301\u200d\u0316", "\u0301\u034f\u0316", "\u0e33\u0316", "\u0eb3\u0316\u0301", "a\u0301\u0316", `a${"\u0301\u0316".repeat(15)}`, "\u0301"])("a megabyte of %j takes under a second", (unit) => {
    const text = unit.repeat(Math.ceil(1_000_000 / Buffer.byteLength(unit)));
    for (const form of FORMS) {
      const start = performance.now();
      normalized(text, form);
      expect(performance.now() - start, form).toBeLessThan(1000);
    }
  });

  it("no other character opens with a mark once it is spelled out", () => {
    const missed: string[] = [];
    for (let code = 0; code < 0x110000; code++) {
      if (code >= 0xd800 && code < 0xe000) continue;
      const char = String.fromCodePoint(code);
      // Class 0 marks (Thai, Lao) do not move, so a run of them is not sorted.
      if (!/[\p{M}\uff9e\uff9f]/u.test(char) && /^(?![\u0e4d\u0ecd])\p{M}/u.test(char.normalize("NFKD"))) missed.push(code.toString(16));
    }
    expect(missed).toEqual([]);
  });
});
