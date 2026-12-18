import { describe, expect, it } from "vitest";
import { copySchema } from "@/lib/ad-generator/schema";
import { adsetBudget, auditMessage, auditSchema, briefFromOffer, builderBudget, conceptsMessage, conceptsSchema, daysInMonth, offerSchema, splitConcepts } from "./offer-rules";

const concept = (callout: string, angle: string) => ({
  callout,
  angle,
  hook: "Właściciele domów z ogrodem",
  primaryText: "Właściciele domów z ogrodem: trawnik bez kosiarki w jeden dzień. Zostaw kontakt.",
  headline: "Ogród bez pracy",
  description: "Wycena gratis",
  cta: "get_quote",
  image: { concept: "Rodzina na tarasie, w tle równy trawnik.", onImageText: "Ogród bez pracy", style: "" },
  compliance: [],
});
const answer = (ads: ReturnType<typeof concept>[]) => ({
  analysis: null,
  hooks: Array.from({ length: 6 }, (_, i) => ({ type: "label", text: `Hook ${i}`, bucket: "new" })),
  ads,
  form: {
    type: "more_volume",
    reason: "volume",
    intro: { headline: "Ogród", text: "Zostaw kontakt" },
    prefill: ["email"],
    questions: [],
    thankYou: { headline: "Dzięki", text: "Zadzwonimy", cta: "Strona" },
  },
});
const score = (n: number) => ({ score: n, improvement: "Dodaj gwarancję zwrotu." });
const audit = {
  scores: Object.fromEntries(["dreamOutcome", "likelihood", "timeDelay", "effort", "guarantee", "scarcityUrgency", "bonuses", "naming"].map((k) => [k, score(6)])),
  magicName: "Ogród bez pracy w 1 dzień",
  callouts: ["Masz ogród?", "Właściciele domów: to dla was.", "Koniec z kosiarką!"],
};

describe("builderBudget", () => {
  it("is ceil(goal × target CPL × 1.2 / days in month), in whole units", () => {
    // 150 × 20 × 1.2 = 3600; / 31 = 116.13 → 117.
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: null })).toEqual({ uncapped: 117, daily: 117, capped: false });
    // 100 × 25 × 1.2 / 30 is exactly 100: no float error pushes it to 101.
    expect(builderBudget({ monthlyLeads: 100, targetCpl: 25, days: 30, dailyCap: null }).daily).toBe(100);
    // Cents count: 7 × 19.99 × 1.2 = 167.916; / 28 = 5.997 → 6.
    expect(builderBudget({ monthlyLeads: 7, targetCpl: 19.99, days: 28, dailyCap: null }).daily).toBe(6);
  });

  it("is capped by the daily spend cap (whole units) only when it goes over it", () => {
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 100.5 })).toEqual({ uncapped: 117, daily: 100, capped: true });
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 117 })).toEqual({ uncapped: 117, daily: 117, capped: false });
    expect(builderBudget({ monthlyLeads: 150, targetCpl: 20, days: 31, dailyCap: 0 }).capped).toBe(false);
  });

  it("splits the daily budget over one ad set per concept without going over it, at least 1", () => {
    expect(adsetBudget(117, 3)).toBe(39);
    expect(adsetBudget(100, 3)).toBe(33);
    expect(adsetBudget(2, 5)).toBe(1);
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

describe("conceptsSchema", () => {
  it("takes 3–5 concepts with different callout types and angles; the copy schema then drops the tags", () => {
    const parsed = conceptsSchema.safeParse(answer([concept("question", "Co: efekt"), concept("label", "Kto: sąsiedzi"), concept("exclamation", "Kiedy: rano")]));
    expect(parsed.success).toBe(true);
    const { pkg, callouts } = splitConcepts(parsed.data as never);
    expect(callouts).toEqual(["question", "label", "exclamation"]);
    expect(copySchema.safeParse(pkg).success).toBe(true);
    expect(pkg.ads[0]).not.toHaveProperty("callout");
  });

  it("refuses variants of one ad: the same callout type, or the same angle in other words' case and spacing", () => {
    expect(conceptsSchema.safeParse(answer([concept("question", "A"), concept("question", "B"), concept("label", "C")])).success).toBe(false);
    expect(conceptsSchema.safeParse(answer([concept("question", "Efekt  bez pracy"), concept("label", "efekt bez pracy"), concept("list", "C")])).success).toBe(false);
  });

  it("refuses fewer than 3 or more than 5 concepts and an unknown callout type", () => {
    expect(conceptsSchema.safeParse(answer([concept("question", "A"), concept("label", "B")])).success).toBe(false);
    const six = ["label", "question", "conditional", "command", "statement", "list"].map((c, i) => concept(c, `Kąt ${i}`));
    expect(conceptsSchema.safeParse(answer(six)).success).toBe(false);
    expect(conceptsSchema.safeParse(answer([concept("shout", "A"), concept("label", "B"), concept("list", "C")])).success).toBe(false);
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
    expect(conceptsMessage("BRIEF", { monthlyLeads: 150, targetCpl: 20, currency: "PLN" })).toBe("TASK: campaign_concepts\nBRIEF\n\nGoal (data): 150 leads a month at about 20 PLN each.");
  });

  it("prefill the generator brief: the price joins the offer when it fits", () => {
    expect(briefFromOffer(offer)).toMatchObject({ offer: "Automatyczne nawadnianie ogrodu\n\nCena: 1900 zł", offerName: "Ogród bez pracy", language: "en" });
    expect(briefFromOffer(offer)).not.toHaveProperty("price");
    const long = offerSchema.parse({ offer: "x".repeat(1995), price: "1900 zł" });
    expect(briefFromOffer(long).offer).toBe("x".repeat(1995));
  });
});
