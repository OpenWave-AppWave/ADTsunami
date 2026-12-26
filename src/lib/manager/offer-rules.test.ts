import { describe, expect, it } from "vitest";
import { auditMessage, auditSchema, briefFromOffer, builderBudget, daysInMonth, leftBudget, offerSchema } from "./offer-rules";

const score = (n: number) => ({ score: n, improvement: "Dodaj gwarancję zwrotu." });
const audit = {
  scores: Object.fromEntries(["dreamOutcome", "likelihood", "timeDelay", "effort", "guarantee", "scarcityUrgency", "bonuses", "naming"].map((k) => [k, score(6)])),
  magicName: "Ogród bez pracy w 1 dzień",
  callouts: ["Masz ogród?", "Właściciele domów: to dla was.", "Koniec z kosiarką!"],
};

it("an audit keeps texts as the database takes them", () => {
  const parsed = auditSchema.parse({ ...audit, magicName: "Ogród\0 bez pracy", callouts: ["Masz\ud83d ogród?", ...audit.callouts.slice(1)] });
  expect([parsed.magicName, parsed.callouts[0]]).toEqual(["Ogród bez pracy", "Masz\uFFFD ogród?"]);
});

describe("builderBudget", () => {
  it("is ceil(goal × target CPL × 1.2 / days in month), in whole units", () => {
    // 150 × 20 × 1.2 = 3600; / 31 = 116.13 → 117.
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: null })).toEqual({ daily: 117, capped: false });
    // 100 × 25 × 1.2 / 30 is exactly 100: no float error pushes it to 101.
    expect(builderBudget({ monthlyLeads: 100, targetCpl: 25, days: 30, dailyCap: null }).daily).toBe(100);
    // Cents count: 7 × 19.99 × 1.2 = 167.916; / 28 = 5.997 → 6.
    expect(builderBudget({ monthlyLeads: 7, targetCpl: 19.99, days: 28, dailyCap: null }).daily).toBe(6);
  });

  it("is capped by the daily spend cap (whole units) only when it goes over it", () => {
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 100.5 })).toEqual({ daily: 100, capped: true });
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 117 })).toEqual({ daily: 117, capped: false });
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 0 }).capped).toBe(false);
  });

  it("leaves a new campaign what the running ones do not take, and at least about one lead a day", () => {
    expect(leftBudget({ daily: 120, running: 0, cpl: 30 })).toEqual({ amount: 120, covered: false });
    expect(leftBudget({ daily: 120, running: 49.5, cpl: 30 })).toEqual({ amount: 70, covered: false });
    expect(leftBudget({ daily: 120, running: 90, cpl: 30 })).toEqual({ amount: 30, covered: false });
    expect(leftBudget({ daily: 120, running: 300, cpl: 29.5 })).toEqual({ amount: 30, covered: true });
    // A goal of a few leads a month needs less than one lead a day costs.
    expect(leftBudget({ daily: 6, running: 100, cpl: 30 })).toEqual({ amount: 6, covered: true });
  });

  it("knows the days of a month, leap years too", () => {
    expect([daysInMonth(2026, 2), daysInMonth(2028, 2), daysInMonth(2026, 12), daysInMonth(2026, 4)]).toEqual([28, 29, 31, 30]);
  });
});

describe("auditSchema", () => {
  it("takes 1–10 scores with an improvement each, a MAGIC name and exactly three callouts", () => {
    expect(auditSchema.safeParse(audit).success).toBe(true);
    expect(auditSchema.safeParse({ ...audit, scores: { ...audit.scores, guarantee: score(11) } }).success).toBe(false);
    expect(auditSchema.safeParse({ ...audit, scores: { ...audit.scores, naming: score(6.5) } }).success).toBe(false);
    expect(auditSchema.safeParse({ ...audit, callouts: audit.callouts.slice(0, 2) }).success).toBe(false);
    expect(auditSchema.safeParse({ ...audit, scores: { ...audit.scores, bonuses: undefined } }).success).toBe(false);
  });

  it("refuses over-long texts instead of showing them", () => {
    expect(auditSchema.safeParse({ ...audit, magicName: "x".repeat(121) }).success).toBe(false);
    expect(auditSchema.safeParse({ ...audit, scores: { ...audit.scores, effort: { score: 5, improvement: "x".repeat(401) } } }).success).toBe(false);
  });
});

describe("offer messages", () => {
  const offer = offerSchema.parse({ offer: "Automatyczne nawadnianie ogrodu", offerName: "Ogród bez pracy", price: "1900 zł", language: "en" });

  it("send the offer as data with the task marker the answer is checked against, and never anything else", () => {
    const message = auditMessage(offer);
    expect(message.startsWith("TASK: offer_audit\nWrite every text in English.")).toBe(true);
    expect(message).toContain('Offer: "Automatyczne nawadnianie ogrodu"');
    expect(message).toContain('Price: "1900 zł"');
    // Empty fields are left out.
    expect(message).not.toContain("avatar");
  });

  it("start a new ad: the price joins the offer when it fits", () => {
    expect(briefFromOffer(offer)).toMatchObject({ offer: "Automatyczne nawadnianie ogrodu\n\nCena: 1900 zł", offerName: "Ogród bez pracy", language: "en" });
    expect(briefFromOffer(offer)).not.toHaveProperty("price");
    const long = offerSchema.parse({ offer: "x".repeat(1995), price: "1900 zł" });
    expect(briefFromOffer(long).offer).toBe("x".repeat(1995));
  });
});
