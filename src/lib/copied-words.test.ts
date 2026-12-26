import { expect, it } from "vitest";
import { copiedFlags, copiedPassage } from "./copied-words";

const THEIRS = "Nie masz czasu? Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień. Zadzwoń!";

it("finds seven words in a row, whatever their case, accents, marks and line breaks", () => {
  expect(copiedPassage("U nas: ZAKLADAMY automatyczne – nawadnianie,\ni robota koszącego W jeden dzień, od ręki.", [THEIRS], [])).toBe("ZAKLADAMY automatyczne – nawadnianie,\ni robota koszącego W jeden dzień");
  expect(copiedPassage("Zakładamy automatyczne nawadnianie i robota koszącego", [THEIRS], [])).toBeNull();
  expect(copiedPassage("W jeden dzień zakładamy nawadnianie, automatyczne i bez robota koszącego.", [THEIRS], [])).toBeNull();
});

it("does not count numbers, on either side", () => {
  expect(copiedPassage("Tylko 50 zł za kurs 3 dni online", ["Tylko 99 zł za kurs 5 dni online"], [])).toBeNull();
  expect(copiedPassage("Zakładamy 2 automatyczne nawadnianie i 1 robota koszącego w jeden dzień", [THEIRS], [])).not.toBeNull();
});

it("leaves us our own words, and does not join two texts of the other ad into one", () => {
  expect(copiedPassage(THEIRS, [THEIRS], ["Od 2009 roku zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień."])).toMatch(/^Nie masz czasu/);
  expect(copiedPassage("Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień.", [THEIRS], ["zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień"])).toBeNull();
  expect(copiedPassage("jeden dwa trzy cztery pięć sześć siedem", ["jeden dwa trzy cztery", "pięć sześć siedem"], [])).toBeNull();
});

it("marks every place of a package that repeats the ad", () => {
  const ad = { angle: "", hook: "Nasze", primaryText: `Dzień dobry. ${THEIRS}`, headline: "Nasz nagłówek", description: "", cta: "learn_more" as const, image: { concept: "", onImageText: "", style: "" }, compliance: [] };
  const form = { type: "more_volume" as const, reason: "", intro: { headline: "", text: THEIRS }, prefill: ["email" as const], questions: [], privacyNote: "", thankYou: { headline: "", text: "", cta: "" } };
  const flags = copiedFlags({ ads: [{ ...ad, primaryText: "Nasz tekst" }, ad], form }, [THEIRS], []);
  expect(flags.map((f) => [f.ad, f.field, f.message])).toEqual([[1, "primaryText", "copied_words"], [null, "form", "copied_words"]]);
  expect(flags[0].text).toMatch(/^Nie masz czasu.*dzień. Zadzwoń$/);
});
