import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { changeEffect, type ChangeT, changeValue, heldBudget, needsNameConfirmation, sameName } from "./ad-change-text";

const plT = createTranslator({ locale: "pl", messages: pl, namespace: "changes" }) as unknown as ChangeT;
const enT = createTranslator({ locale: "en", messages: en, namespace: "changes" }) as unknown as ChangeT;
const plF = createFormatter({ locale: "pl", timeZone: "Europe/Warsaw" });
const enF = createFormatter({ locale: "en", timeZone: "Europe/Warsaw" });
// Intl puts a narrow no-break space before "zł" and as the thousands separator.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const effect = (...args: Parameters<typeof changeEffect>) => plain(changeEffect(...args));

describe("changeEffect (the dialog's preview, feature 014)", () => {
  const pause = { type: "campaign", field: "status", before: "active", after: "paused", currency: "PLN", spendToday: 123, budgetRemaining: null } as const;

  it("says that pausing stops the ads, with today's spend so far", () => {
    expect(effect(plT, plF, pause)).toBe("Kampania przestanie wyświetlać reklamy. Wydatki dziś do tej pory: 123,00 zł.");
    expect(effect(enT, enF, { ...pause, type: "adset" })).toBe("The ad set stops showing ads. Spent today so far: PLN 123.00.");
    expect(effect(plT, plF, { ...pause, type: "ad", before: "paused", after: "active", spendToday: 0 })).toBe(
      "Reklama znów zacznie wyświetlać reklamy i wydawać budżet. Wydatki dziś do tej pory: 0,00 zł.",
    );
  });

  it("gives a daily budget's change in % and the daily spend it implies", () => {
    expect(effect(enT, enF, { ...pause, field: "daily_budget", before: "15000", after: "22500" })).toBe(
      "Daily budget: PLN 150.00 → PLN 225.00 (+50%). Meta spends about PLN 225.00 a day on average: up to 75% more on some days, never more than 7 times it in a week.",
    );
    expect(effect(plT, plF, { ...pause, field: "daily_budget", before: "15000", after: "7500" })).toMatch(/^Budżet dzienny: 150,00 zł → 75,00 zł \(-50%\)\. Meta wyda średnio około 75,00 zł dziennie/);
  });

  it("gives a lifetime budget's change and what is left to spend after it", () => {
    const lifetime = { ...pause, field: "lifetime_budget", before: "100000", after: "150000", budgetRemaining: "2000" } as const;
    expect(effect(enT, enF, lifetime)).toBe("Lifetime budget: PLN 1,000.00 → PLN 1,500.00 (+50%). About PLN 520.00 will be left to spend.");
    // Lowered below what was spent: nothing is left, never a negative amount.
    expect(effect(enT, enF, { ...lifetime, after: "50000" })).toBe("Lifetime budget: PLN 1,000.00 → PLN 500.00 (-50%). About PLN 0.00 will be left to spend.");
    expect(effect(enT, enF, { ...lifetime, budgetRemaining: null })).toBe("Lifetime budget: PLN 1,000.00 → PLN 1,500.00 (+50%).");
  });

  it("uses the currency's own offsets (whole yen)", () => {
    expect(effect(enT, enF, { ...pause, currency: "JPY", field: "daily_budget", before: "1000", after: "1200" })).toMatch(/^Daily budget: ¥1,000 → ¥1,200 \(\+20%\)/);
  });
});

describe("changeValue (history, email, Slack)", () => {
  it("shows a status by name and a budget as money", () => {
    expect(changeValue(plT, plF, "status", "paused", null)).toBe("Wstrzymane");
    expect(changeValue(enT, enF, "status", "active", null)).toBe("Active");
    expect(plain(changeValue(enT, enF, "daily_budget", "22550", "EUR"))).toBe("€225.50");
  });
});

describe("needsNameConfirmation (large budget changes)", () => {
  it("asks for the name above +50% or below half, not otherwise", () => {
    const n = (before: number, after: number) => needsNameConfirmation(BigInt(before), BigInt(after));
    expect(n(10000, 15000)).toBe(false);
    expect(n(10000, 15001)).toBe(true);
    expect(n(10000, 30000)).toBe(true);
    expect(n(10000, 5000)).toBe(false);
    expect(n(10000, 4999)).toBe(true);
    expect(n(10000, 9000)).toBe(false);
  });

  it("matches the typed name regardless of spaces and letter case", () => {
    expect(sameName("  zimowa   WYPRZEDAŻ ", "Zimowa wyprzedaż")).toBe(true);
    expect(sameName("Zimowa", "Zimowa wyprzedaż")).toBe(false);
    expect(sameName(undefined, "Zimowa wyprzedaż")).toBe(false);
  });
});

describe("heldBudget (our stored budget for the controls)", () => {
  it("takes the daily budget first, in Meta's offset units of the currency", () => {
    expect(heldBudget("150.00", null, "PLN")).toEqual({ field: "daily_budget", units: "15000" });
    expect(heldBudget(null, "1000.50", "EUR")).toEqual({ field: "lifetime_budget", units: "100050" });
    expect(heldBudget("1500.00", null, "JPY")).toEqual({ field: "daily_budget", units: "1500" });
    expect(heldBudget(null, null, "PLN")).toBeNull();
  });
});
