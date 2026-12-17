import { describe, expect, it } from "vitest";
import { majorToMetaAmount, metaAmountToMajor } from "./meta-currency";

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

describe("majorToMetaAmount (feature 014: what a member types becomes Meta's offset units)", () => {
  it("uses Meta's offsets and the member's decimal separator", () => {
    expect(majorToMetaAmount("150", "PLN")).toBe(BigInt(15000));
    expect(majorToMetaAmount("150.5", "EUR")).toBe(BigInt(15050));
    expect(majorToMetaAmount("1 234,56", "PLN")).toBe(BigInt(123456));
    expect(majorToMetaAmount("0.05", "USD")).toBe(BigInt(5));
    expect(majorToMetaAmount("1500", "JPY")).toBe(BigInt(1500));
    expect(majorToMetaAmount("1500", "TWD")).toBe(BigInt(1500));
    expect(metaAmountToMajor(majorToMetaAmount("99.99", "BHD") as bigint, "BHD")).toBe("99.99");
  });

  it("refuses what is not a positive amount with the currency's decimals", () => {
    for (const [value, currency] of [["0", "PLN"], ["0.00", "EUR"], ["-5", "PLN"], ["1.234", "PLN"], ["1500.5", "JPY"], ["1e3", "PLN"], ["", "PLN"], ["12 zł", "PLN"], ["1".repeat(16), "PLN"]]) {
      expect(majorToMetaAmount(value, currency), `${value} ${currency}`).toBeNull();
    }
  });
});
