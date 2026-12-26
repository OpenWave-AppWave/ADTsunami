import { expect, it } from "vitest";
import { amount, typedNumber } from "./typed";

it("writes a number with the comma or the point of the language, and reads back the same one", () => {
  expect(typedNumber("67.560000", "pl")).toBe("67,56");
  expect(typedNumber(0.8, "en")).toBe("0.8");
  for (const locale of ["pl", "en"]) for (const v of [0.8, 2, 1234.5, 0]) expect(amount(typedNumber(v, locale))).toBe(v);
  expect(typedNumber(null, "pl")).toBe("");
  expect(amount("")).toBeNull();
  expect(amount("1 500,50")).toBe(1500.5);
});
