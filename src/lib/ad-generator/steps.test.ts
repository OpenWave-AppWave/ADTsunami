import { describe, expect, it } from "vitest";
import { GOAL_CTAS } from "@/lib/ad-goals";
import { CHAT_LIMITS, LEAD_CTAS, LINK_CTAS, type Place, placeInput, type PublishPlan } from "@/lib/ad-publish-plan";
import type { Cta } from "./schema";
import { briefSchema } from "./schema";
import { addressesOf, adoptOffer, autoName, CHAT_WORDS, chosenAtOrder, CTA_CODES, type Flow, flowSchema, freeName, mergeOffer, NO_FLOW, noteKey, type Offer, offerToKeep, openStep, orderSettled, outcomeOf, placeAfter, reachedStep, restoredOffer, sameOffer, settleOffer, siteAfter, siteOf, tickedNotes } from "./steps";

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

describe("the first step while more than one hand writes it", () => {
  const offer = (brief: Partial<Offer["brief"]> = {}): Offer => ({ name: "Ogród", goal: "leads", brief: { ...briefSchema.parse({ offer: "Ogrody" }), ...brief }, accountId: null, referenceAdId: null, referenceCopy: "", join: null });
  const known = offer();

  it("follows what is kept, but not under the member's hands", () => {
    const now = offer({ avatar: "Od AI", proof: "Od AI", bonuses: "Od AI" });
    const { typed, base } = adoptOffer(offer({ avatar: "Moje" }), known, now, "proof");
    expect(typed.brief).toMatchObject({ avatar: "Moje", proof: "", bonuses: "Od AI" });
    expect(base.brief).toMatchObject({ avatar: "", proof: "", bonuses: "Od AI" });
    // Out of the field again, it takes what was written there meanwhile.
    expect(adoptOffer(typed, base, now, null).typed.brief.proof).toBe("Od AI");
  });

  it("goes on from what it has just saved, so that the next words are no conflict with it", () => {
    const now = offer({ avatar: "Moje" });
    const { typed, base } = adoptOffer(offer({ avatar: "Moje słowa" }), known, now, "avatar", offer({ avatar: "Moje " }));
    expect(typed.brief.avatar).toBe("Moje słowa");
    expect(mergeOffer(base, typed, now, null)).toEqual({ offer: typed, conflicts: [] });
  });

  it("lets a member's words win over the AI's, and nobody's over another member's", () => {
    const now = offer({ avatar: "Od AI", proof: "Cudze" });
    const { offer: merged, conflicts } = mergeOffer(known, offer({ avatar: "Moje", proof: "Moje" }), now, { avatar: "Od AI" });
    expect(merged.brief).toMatchObject({ avatar: "Moje", proof: "Cudze" });
    expect(conflicts).toEqual(["proof"]);
    // Kept over theirs, once the member said so.
    const base = settleOffer(known, now, conflicts);
    expect(mergeOffer(base, offer({ avatar: "Moje", proof: "Moje" }), now, { avatar: "Od AI" }).conflicts).toEqual([]);
  });
});

describe("what the first step saves by itself", () => {
  const offer = (change: Partial<Offer> = {}): Offer => ({ name: "Ogród", goal: "leads", brief: briefSchema.parse({ offer: "Ogrody" }), accountId: null, referenceAdId: null, referenceCopy: "", join: null, ...change });
  const join = { campaignId: "7300", adsetId: null };
  const kept = offer({ accountId: "1", join });

  it("leaves the account and the campaign that are only out of reach", () => {
    const start = offer({ accountId: null, join: null });
    const typed = offer({ accountId: null, join: null, name: "Nowa" });
    expect(offerToKeep(typed, start, kept, kept)).toEqual({ ...kept, name: "Nowa" });
  });

  it("takes the ones a member chose, also back to the one it opened with", () => {
    const gone = offer({ accountId: null });
    expect(offerToKeep(offer({ accountId: "2" }), gone, kept, kept)).toMatchObject({ accountId: "2" });
    const usual = offer({ accountId: "3" });
    const none = offer();
    expect(offerToKeep(usual, usual, none, none).accountId).toBeNull();
    expect(offerToKeep(usual, usual, none, offer({ accountId: "2" })).accountId).toBe("3");
    expect(offerToKeep(offer({ accountId: "1" }), kept, kept, kept).join).toBeNull();
  });
});

describe("a first step nobody saved yet", () => {
  const offer = (change: Partial<Offer> = {}): Offer => ({ name: "", goal: "leads", brief: { ...briefSchema.parse({ offer: "---" }), offer: "" }, accountId: "1", referenceAdId: null, referenceCopy: "", join: null, ...change });
  const join = { campaignId: "7", adsetId: null };

  it("comes back as it was typed", () => {
    const typed = offer({ name: "Ogród", goal: "traffic", accountId: "2", brief: { ...offer().brief, offer: "Ogrody w jeden dzień", proof: "120 ogrodów" } });
    expect(restoredOffer(JSON.stringify(typed), offer(), ["1", "2"])).toEqual(typed);
  });

  it("does not bring back an account or a campaign that takes no ads now, nor what is no offer", () => {
    const kept = JSON.stringify(offer({ accountId: "2", join }));
    expect(restoredOffer(kept, offer(), ["1"])).toMatchObject({ accountId: "1", join: null });
    expect(restoredOffer(kept, offer({ join }), ["1"])).toMatchObject({ join });
    for (const rubbish of ["", "{", "null", "[]", '{"name":1}']) expect(restoredOffer(rubbish, offer(), ["1"]), rubbish).toBeNull();
  });

  it("keeps only the offer's own fields, whatever else came along", () => {
    const strange = offer({ brief: { ...offer().brief, offer: "Ogrody", budget: "100" } as Offer["brief"] });
    const { offer: merged } = mergeOffer(offer(), strange, offer(), null);
    expect(Object.keys(merged.brief).sort()).toEqual(Object.keys(briefSchema.shape).sort());
    expect(merged.brief.offer).toBe("Ogrody");
    expect(sameOffer(merged, restoredOffer(JSON.stringify(strange), offer(), ["1"]) as Offer)).toBe(true);
  });
});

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

  it("is for leads when it was kept before there was a choice, and for the goal kept since", () => {
    expect(flowSchema.parse({ accountId: "1001" }).goal).toBe("leads");
    expect(flowSchema.parse({ goal: "sales" }).goal).toBe("sales");
    expect(flowSchema.parse({ goal: "likes" }).goal).toBe("leads");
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
    // The same words of another's ad in two places are two things to correct.
    const [text, form] = (["passage", "form"] as const).map((where) => ({ where, passage: "zielony trawnik" }));
    expect(tickedNotes([health, text, form], [noteKey(form)])).toEqual([2]);
  });
});

describe("the place of the next ad", () => {
  const chosen = { ...place, form: { kind: "new" as const, name: "Formularz", privacyUrl: "https://ogrody.example/p", questions: [] } };
  const plan = { pageId: "5001", currency: "PLN", dailyBudget: "5000", campaign: { kind: "new", name: "Wiosna" }, form: { kind: "new", name: "Formularz" } } as PublishPlan;
  const made = { adAccountId: "1001", plan, progress: { campaign: { id: "9001" }, form: { id: "6002" } }, created: true };
  const after = (place: Place, change: Partial<typeof made> = {}, goal: Flow["goal"] = "leads") => placeAfter({ goal, accountId: "1001", place }, { ...made, ...change });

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
    // The ad is for something else now: a campaign for leads is no place for it.
    expect(after(chosen, {}, "traffic")).toEqual(chosen);
    expect(after(chosen, { created: false })).toEqual({ ...chosen, form: { kind: "existing", id: "6002" } });
  });
});

describe("what an ad starts with", () => {
  it("is named after its offer, cut at a word", () => {
    expect(autoName({ offer: "Nawadnianie\nz montażem", offerName: "" })).toBe("Nawadnianie");
    expect(autoName({ offer: "Nawadnianie", offerName: "Ogród bez pracy" })).toBe("Ogród bez pracy");
    expect(autoName({ offer: "Montujemy automatyczne nawadnianie ogrodów w jeden dzień", offerName: "" })).toBe("Montujemy automatyczne nawadnianie…");
  });

  it("uses only buttons Meta runs on a form or on a link, each its own", () => {
    const codes = (ctas: readonly Cta[]) => ctas.map((cta) => CTA_CODES[cta as keyof typeof CTA_CODES]);
    for (const code of codes(GOAL_CTAS.leads)) expect(LEAD_CTAS).toContain(code);
    for (const code of codes([...GOAL_CTAS.traffic, ...GOAL_CTAS.sales])) expect(LINK_CTAS).toContain(code);
    expect(new Set(Object.values(CTA_CODES)).size).toBe(Object.values(CTA_CODES).length);
  });

  it("opens a chat with words both ways to Meta take", () => {
    for (const words of Object.values(CHAT_WORDS)) {
      expect(placeInput.safeParse({ ...place, chat: { app: "messenger", ...words } }).success).toBe(true);
      for (const question of words.questions) expect(question.length).toBeLessThanOrEqual(CHAT_LIMITS.question.zernio);
    }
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
    // The Page is no site to send visitors or buyers to.
    expect(siteOf("https://www.facebook.com/5001")).toBe("");
    expect(siteOf("https://a.example")).toBe("https://a.example");
  });

  it("changes the site with the Page, unless a member typed one", () => {
    const page = { id: "5002", websiteUrl: "https://b.example", privacyUrl: "" };
    expect(siteAfter(null, page, null)).toBe("https://b.example");
    // Never the former Page's: with none known the field is empty and asks.
    expect(siteAfter(null, { ...page, websiteUrl: "" }, null)).toBe("");
    expect(siteAfter("https://typed.example", page, null)).toBe("https://typed.example");
  });
});

it("an order is settled when every picture of it stands there with its result", () => {
  const img = (id: string, status: string) => ({ id, status });
  expect(orderSettled(["a", "b"], [img("a", "done"), img("b", "failed"), img("c", "pending")])).toBe(true);
  expect(orderSettled(["a", "b"], [img("a", "done"), img("b", "pending")])).toBe(false);
  expect(orderSettled(["a", "b"], [img("a", "done")])).toBe(false);
  expect(orderSettled([], [img("a", "done")])).toBe(false);
});

describe("chosenAtOrder", () => {
  const film = (status: "checking" | "ready") => [{ id: "film", status }];
  it("keeps the picture marked on the screen, and a film that is still being checked before any other mark", () => {
    expect(chosenAtOrder("old", "newer", [])).toBe("newer");
    expect(chosenAtOrder("old", null, [])).toBe("old");
    expect(chosenAtOrder("film", "film", film("ready"))).toBe("film");
    // Not marked yet: an older picture stands in for it meanwhile.
    expect(chosenAtOrder("film", "older", film("checking"))).toBe("film");
    expect(chosenAtOrder("older", "older", film("checking"))).toBe("older");
  });
});
