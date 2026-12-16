import { describe, expect, it } from "vitest";
import { toStorable } from "./storable";

describe("toStorable", () => {
  it("drops NUL, cuts to the limit and never leaves half a surrogate pair", () => {
    expect(toStorable("a\0b")).toBe("ab");
    expect(toStorable("abcdef", 3)).toBe("abc");
    expect(toStorable("ab😀", 3)).toBe("ab\uFFFD");
  });
});
