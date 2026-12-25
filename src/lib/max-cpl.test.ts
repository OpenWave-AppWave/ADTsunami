import { expect, it } from "vitest";
import { maxCpl } from "./max-cpl";

it("is the value × the share for marketing × the conversion, to the cent, from the numbers as they are stored", () => {
  expect(maxCpl(5000, 20, 10)).toBe(100);
  expect(maxCpl(1234.56, 12.5, 3.33)).toBe(5.14);
  expect(maxCpl(1000, 12.344, 10)).toBe(maxCpl(1000, 12.34, 10));
  expect(maxCpl(1, 0.01, 0.01)).toBe(0);
});
