import { describe, expect, it } from "vitest";
import { metaAmountToMajor } from "./meta-currency";

describe("metaAmountToMajor", () => {
  it("uses Meta's offsets, not Intl's digits", () => {
    expect(metaAmountToMajor(BigInt(123456), "EUR")).toBe("1234.56");
    expect(metaAmountToMajor(BigInt(5), "PLN")).toBe("0.05");
    // Meta counts whole units for these even where Intl uses decimals (TWD) and 1/100 where Intl uses 3 (BHD).
    expect(metaAmountToMajor(BigInt(1500), "TWD")).toBe("1500");
    expect(metaAmountToMajor(BigInt(1500), "JPY")).toBe("1500");
    expect(metaAmountToMajor(BigInt(1500), "BHD")).toBe("15.00");
  });
});
