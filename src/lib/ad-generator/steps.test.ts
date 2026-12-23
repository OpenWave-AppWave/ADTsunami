import { describe, expect, it } from "vitest";
import { LEAD_CTAS, type Place, type PublishPlan } from "@/lib/ad-publish-plan";
import { addressesOf, autoName, CTA_CODES, flowSchema, freeName, NO_FLOW, noteKey, openStep, outcomeOf, placeAfter, reachedStep, tickedNotes } from "./steps";

const pick = { versionId: "2a5e1d3c-3b1f-4b55-8f0a-5d7c9e0b1a22", adIndex: 1 };
const imageId = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e44";
const place = {
  pageId: "5001",
  pageName: "Ogrody",
  instagramId: null,
  websiteUrl: "https://ogrody.example",
  campaign: { kind: "new" as const, name: "Wiosna" },
  dailyBudget: "50",
  startDate: "2026-12-24",
  countries: ["PL"],
  ageMin: 25,
  ageMax: 55,
  form: { kind: "existing" as const, id: "6001" },
};

describe("the step of an ad", () => {
  it("is the first one that waits for a choice", () => {
    expect(reachedStep(NO_FLOW)).toBe("text");
    expect(reachedStep({ ...NO_FLOW, pick })).toBe("image");
    // A place kept from before does not skip the picture.
    expect(reachedStep({ ...NO_FLOW, pick, place })).toBe("image");
    expect(reachedStep({ ...NO_FLOW, pick, imageId })).toBe("place");
    expect(reachedStep({ ...NO_FLOW, pick, imageId, place })).toBe("check");
  });

  it("opens any finished step and the next one, never one further", () => {
    expect(openStep("offer", "image")).toBe("offer");
    expect(openStep("image", "image")).toBe("image");
    expect(openStep("check", "image")).toBe("image");
    expect(openStep(undefined, "place")).toBe("place");
    expect(openStep(["text"], "place")).toBe("place");
  });

  it("forgets only the kept part that no longer fits, so an ad always opens", () => {
    expect(flowSchema.parse({ accountId: "1001", pick, imageId: "gone", place: { ...place, ageMin: 60 }, old: true })).toEqual({ ...NO_FLOW, accountId: "1001", pick });
    expect(flowSchema.parse({ place })).toEqual({ ...NO_FLOW, place });
  });

  it("is over once its publish exists, until somebody works on the texts again", () => {
    const made = { state: "created", createdAt: new Date("2026-12-23T10:00:00Z") };
    expect(outcomeOf(made, new Date("2026-12-23T09:00:00Z"))).toBe(made);
    expect(outcomeOf(made, new Date("2026-12-23T11:00:00Z"))).toBeNull();
    expect(outcomeOf({ ...made, state: "deleted" }, new Date("2026-12-23T09:00:00Z"))).toBeNull();
    expect(outcomeOf(undefined, new Date())).toBeNull();
  });
});

describe("the ticks of a summary", () => {
  it("belong to what a note says, not to where it stands", () => {
    const guarantee = { severity: "warning" as const, issue: "Gwarancja", fix: "Dodaj regulamin" };
    const health = { severity: "block" as const, issue: "Zdrowie", fix: "" };
    const ticked = [noteKey(guarantee)];
    expect(tickedNotes([guarantee, health], ticked)).toEqual([0]);
    expect(tickedNotes([health], ticked)).toEqual([]);
    expect(tickedNotes([health, guarantee], ticked)).toEqual([1]);
  });
});

describe("the place of the next ad", () => {
  const chosen = { ...place, form: { kind: "new" as const, name: "Formularz", privacyUrl: "https://ogrody.example/p", questions: [] } };
  const plan = { pageId: "5001", currency: "PLN", dailyBudget: "5000", campaign: { kind: "new", name: "Wiosna" }, form: { kind: "new", name: "Formularz" } } as PublishPlan;
  const made = { adAccountId: "1001", plan, progress: { campaign: { id: "9001" }, form: { id: "6002" } }, created: true };
  const after = (place: Place, change: Partial<typeof made> = {}) => placeAfter({ accountId: "1001", place }, { ...made, ...change });

  it("is the campaign and the form just made, without a budget", () => {
    const next = { ...chosen, campaign: { kind: "existing", id: "9001" }, form: { kind: "existing", id: "6002" }, dailyBudget: "" };
    expect(after(chosen)).toEqual(next);
    // A third ad in the campaign the second one joined.
    expect(after({ ...chosen, campaign: { kind: "existing", id: "9001" } }, { plan: { ...plan, campaign: { kind: "existing", id: "9001", name: "Wiosna" } } })).toEqual(next);
    expect(reachedStep({ ...NO_FLOW, pick, imageId, place: after(chosen) })).toBe("place");
  });

  it("leaves what was chosen anew meanwhile, and a campaign that holds no ad", () => {
    expect(after({ ...chosen, dailyBudget: "70" })).toMatchObject({ campaign: { kind: "existing" }, dailyBudget: "70" });
    expect(after({ ...chosen, campaign: { kind: "new", name: "Lato" } })).toMatchObject({ campaign: { name: "Lato" }, dailyBudget: "50" });
    expect(after({ ...chosen, pageId: "5002" })).toEqual({ ...chosen, pageId: "5002" });
    expect(after(chosen, { adAccountId: "1002" })).toEqual(chosen);
    expect(after(chosen, { created: false })).toEqual({ ...chosen, form: { kind: "existing", id: "6002" } });
  });
});

describe("what an ad starts with", () => {
  it("is named after its offer, cut at a word", () => {
    expect(autoName({ offer: "Nawadnianie\nz montażem", offerName: "" })).toBe("Nawadnianie");
    expect(autoName({ offer: "Nawadnianie", offerName: "Ogród bez pracy" })).toBe("Ogród bez pracy");
    expect(autoName({ offer: "Montujemy automatyczne nawadnianie ogrodów w jeden dzień", offerName: "" })).toBe("Montujemy automatyczne nawadnianie…");
  });

  it("uses only buttons Meta runs on a form, each its own", () => {
    const codes = Object.values(CTA_CODES);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(LEAD_CTAS).toContain(code);
  });

  it("never proposes a form name the Page already has", () => {
    expect(freeName("Ogród", [])).toBe("Ogród");
    expect(freeName("Ogród", ["Ogród", "Ogród 2"])).toBe("Ogród 3");
  });

  it("takes the addresses remembered for the Page, then its newest form's, then the Page itself", () => {
    const page = { id: "5001", websiteUrl: "", privacyUrl: "" };
    const newest = { privacy: { url: "https://a.example/p" }, website: "https://a.example" };
    expect(addressesOf({ ...page, websiteUrl: "https://b.example", privacyUrl: "https://b.example/p" }, newest)).toEqual({ websiteUrl: "https://b.example", privacyUrl: "https://b.example/p" });
    expect(addressesOf(page, newest)).toEqual({ websiteUrl: "https://a.example", privacyUrl: "https://a.example/p" });
    expect(addressesOf(page, null)).toEqual({ websiteUrl: "https://www.facebook.com/5001", privacyUrl: "" });
  });
});
