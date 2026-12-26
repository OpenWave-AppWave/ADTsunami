import { describe, expect, it } from "vitest";
import { providerCode, toStorable } from "./storable";

describe("toStorable", () => {
  it("drops NUL, cuts to the limit and never leaves half a character", () => {
    expect(toStorable("a\0b")).toBe("ab");
    expect(toStorable("abcdef", 3)).toBe("abc");
    expect(toStorable("ab😀", 3)).toBe("ab");
    expect(toStorable("ab😀", 4)).toBe("ab😀");
    expect(toStorable("a\ud83db")).toBe("a\uFFFDb");
  });
});

it("a provider's code is a plain word or none", () => {
  expect(["invalid_field_value", "rejectedContent", "a\nb", "a\0b", "a b", "", "x".repeat(81), 5, undefined].map((code) => providerCode.parse(code))).toEqual(["invalid_field_value", "rejectedContent", ...Array(7).fill(undefined)]);
});
