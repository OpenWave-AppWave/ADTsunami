import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { changeEffect, type ChangeT, changeValue, heldBudget, needsNameConfirmation, sameName, type Spending, spendingText, spendingTotal } from "./ad-change-text";

const plT = createTranslator({ locale: "pl", messages: pl, namespace: "changes" }) as unknown as ChangeT;
const enT = createTranslator({ locale: "en", messages: en, namespace: "changes" }) as unknown as ChangeT;
const plF = createFormatter({ locale: "pl", timeZone: "Europe/Warsaw" });
const enF = createFormatter({ locale: "en", timeZone: "Europe/Warsaw" });
// Intl puts a narrow no-break space before "zł" and as the thousands separator.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const effect = (...args: Parameters<typeof changeEffect>) => plain(changeEffect(...args));

describe("changeEffect (the dialog's preview, feature 014)", () => {
  const pause = { type: "campaign", field: "status", before: "active", after: "paused", currency: "PLN", spendToday: 123, budgetRemaining: null, spends: null } as const;

  it("says that pausing stops the ads, with today's spend so far", () => {
    expect(effect(plT, plF, pause)).toBe("Kampania przestanie wyświetlać reklamy. Wydatki dziś do tej pory: 123,00 zł.");
    expect(effect(enT, enF, { ...pause, type: "adset" })).toBe("The ad set stops showing ads. Spent today so far: PLN 123.00.");
    expect(effect(plT, plF, { ...pause, type: "ad", before: "paused", after: "active", spendToday: 0, spends: { from: "adset", budgets: [{ id: "81", daily: "5000", lifetime: null, left: null }] } })).toBe(
      "Reklama znów zacznie wyświetlać reklamy i wydawać budżet. Wydatki dziś do tej pory: 0,00 zł. Może wydawać budżet zestawu reklam: 50,00 zł dziennie. Jest wspólny dla wszystkich reklam w zestawie.",
    );
    expect(effect(enT, enF, { ...pause, before: "paused", after: "active" })).toMatch(/We could not check how much it may spend\./);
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

describe("what resuming may spend", () => {
  const daily = (id: string, units: string) => ({ id, daily: units, lifetime: null, left: null });
  const lifetime = (id: string, units: string, left: string) => ({ id, daily: null, lifetime: units, left });
  const text = (...[type, spends, currency = "PLN"]: [Parameters<typeof spendingText>[2], Spending | null, string?]) => plain(spendingText(enT, enF, type, spends, currency));

  it("names whose budget it is, and says plainly when there is none to spend or nobody could tell", () => {
    expect(text("campaign", { from: "campaign", budgets: [daily("1", "1500")] }, "JPY")).toBe("It may spend its own budget: ¥1,500 a day.");
    expect(text("adset", { from: "adset", budgets: [lifetime("2", "100000", "2000")] })).toBe("It may spend its own budget: PLN 1,000.00 in total (PLN 20.00 left).");
    expect(text("campaign", { from: "adsets", budgets: [daily("2", "5000"), daily("3", "2550"), lifetime("4", "100000", "2000")] })).toBe(
      "It may spend the budgets of its 3 switched-on ad sets, together PLN 75.50 a day and PLN 1,000.00 in total (PLN 20.00 left).",
    );
    expect(text("adset", { from: "campaign", budgets: [daily("1", "5000")] })).toMatch(/^It may spend the campaign's budget: PLN 50\.00 a day\./);
    expect(text("campaign", { from: "adsets", budgets: [] })).toMatch(/nothing is spent until you switch one on/);
    expect(text("ad", null)).toMatch(/^We could not check/);
  });

  it("adds each shared budget once, and says what is not in the sum", () => {
    const shared: Spending = { from: "adset", budgets: [daily("81", "5000")] };
    const sum = (...all: (Spending | null)[]) => plain(spendingTotal(plT, plF, all, "PLN"));
    expect(sum(shared, shared, { from: "adset", budgets: [daily("82", "3000")] })).toBe("Wszystko razem może wydawać 80,00 zł dziennie.");
    expect(sum(shared, null, null)).toBe("Wszystko razem może wydawać 50,00 zł dziennie. Nie udało się sprawdzić budżetu 2 pozycji, więc nie ma go w tej sumie.");
    expect(sum(null)).toBe("Nie udało się sprawdzić budżetu 1 pozycji, więc nie ma go w tej sumie.");
    expect(sum({ from: "adsets", budgets: [] })).toBe("");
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
