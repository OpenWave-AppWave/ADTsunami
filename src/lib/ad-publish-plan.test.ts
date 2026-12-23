import { describe, expect, it } from "vitest";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { buildPlan, missingAcknowledgements, nativeBody, publishInput, type PublishInput, type PublishPlan, publishSteps, zernioBody, zonedMidnight } from "./ad-publish-plan";
import { assertWriteAllowed, writeRequest } from "./ads-http";

const note = { issue: "Gwarancja wymaga warunków.", severity: "warning" as const, fix: "Dodaj link do regulaminu." };
const ad = (headline: string, compliance = [note]) => ({
  angle: "a",
  hook: "Chcesz zielony trawnik?",
  primaryText: "Chcesz zielony trawnik? Zakładamy nawadnianie w jeden dzień.",
  headline,
  description: "Gwarancja 30 dni",
  cta: "get_quote" as const,
  image: { concept: "Ogród o zachodzie słońca", onImageText: "", style: "" },
  compliance,
});
const pkg: CopyPackage = {
  analysis: null,
  hooks: [],
  ads: [ad("Ogród bez pracy"), ad("Bez kosiarki", [])],
  form: {
    type: "higher_intent",
    reason: "r",
    intro: { headline: "Wycena w 1 dzień", text: "Odpowiedz na 2 pytania." },
    prefill: ["full_name", "phone_number", "email", "phone_number"],
    questions: [
      { text: "Jak duży jest ogród?", kind: "multiple_choice", options: ["Do 300 m²", "Ponad 300 m²"], qualifying: true, condition: "" },
      { text: "Kiedy zacząć?", kind: "short_answer", options: [], qualifying: false, condition: "" },
    ],
    privacyNote: "",
    thankYou: { headline: "Dziękujemy", text: "Oddzwonimy.", cta: "Zobacz realizacje" },
  },
};
const input: PublishInput = {
  key: "0b8f8c53-4f0c-4f43-9a8e-0c8e2f2f0a11",
  versionId: "2a5e1d3c-3b1f-4b55-8f0a-5d7c9e0b1a22",
  adIndex: 0,
  imageId: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e44",
  adAccountId: "1001",
  pageId: "5001",
  instagramId: null,
  campaign: { kind: "new", name: "ADTsunami · Ogrody · 2026-12-17" },
  dailyBudget: "50,5",
  startDate: "2026-12-18",
  countries: ["PL", "DE"],
  ageMin: 25,
  ageMax: 55,
  primaryText: "Chcesz zielony trawnik?",
  headline: "Ogród bez pracy",
  description: "",
  cta: "SIGN_UP",
  websiteUrl: "https://ogrody.example/oferta",
  form: { kind: "new", name: "Ogrody · 2026-12-17", privacyUrl: "https://ogrody.example/prywatnosc", questions: [1, 0] },
  acknowledged: [0],
};
const context: Parameters<typeof buildPlan>[1] = { source: "native", currency: "PLN", timeZone: "Europe/Warsaw", today: "2026-12-17", pkg, language: "pl", existingCampaign: null, existingForm: null };
const plan = (overrides: Partial<PublishInput> = {}, ctx: Partial<typeof context> = {}): PublishPlan => {
  const built = buildPlan({ ...input, ...overrides }, { ...context, ...ctx });
  if (!built.ok) throw new Error(built.error);
  return built.plan;
};

describe("buildPlan", () => {
  it("turns the typed budget into Meta's offset units of the account currency", () => {
    expect(plan().dailyBudget).toBe("5050");
    expect(plan({ dailyBudget: "5000" }, { currency: "JPY" }).dailyBudget).toBe("5000");
    expect(buildPlan({ ...input, dailyBudget: "50.555" }, context)).toEqual({ ok: false, error: "budget_invalid" });
    expect(buildPlan({ ...input, dailyBudget: "50.5" }, { ...context, currency: "JPY" })).toEqual({ ok: false, error: "budget_invalid" });
  });

  it("refuses while a compliance note of the chosen ad is not ticked", () => {
    expect(buildPlan({ ...input, acknowledged: [] }, context)).toEqual({ ok: false, error: "compliance_unconfirmed" });
    expect(buildPlan({ ...input, adIndex: 1, acknowledged: [] }, context).ok).toBe(true);
    expect(missingAcknowledgements([note, note, note], [2])).toEqual([0, 1]);
  });

  it("starts at midnight of the account's time zone and never in the past", () => {
    expect(plan().startTime).toBe(Date.parse("2026-12-17T23:00:00Z") / 1000);
    expect(plan({ startDate: "2026-07-01" }, { today: "2026-06-30" }).startTime).toBe(Date.parse("2026-06-30T22:00:00Z") / 1000);
    expect(buildPlan({ ...input, startDate: "2026-12-16" }, context)).toEqual({ ok: false, error: "start_in_past" });
  });

  it("builds the form from the proposal: standard questions once each, the picked custom questions in order", () => {
    const { form } = plan();
    expect(form).toMatchObject({ kind: "new", locale: "PL_PL", privacyLinkText: "Polityka prywatności", higherIntent: true, prefill: ["full_name", "phone_number", "email"] });
    expect(form.kind === "new" && form.questions.map((q) => q.text)).toEqual(["Jak duży jest ogród?", "Kiedy zacząć?"]);
  });

  it("refuses an existing campaign or form that is not among the account's", () => {
    expect(buildPlan({ ...input, campaign: { kind: "existing", id: "9001" } }, context)).toEqual({ ok: false, error: "not_found" });
    expect(plan({ campaign: { kind: "existing", id: "9001" } }, { existingCampaign: { id: "9001", name: "Leady" } }).adsetName).toBe("Leady · PL, DE 25–55");
  });

  it("accepts only https addresses and an age range that goes up", () => {
    expect(publishInput.safeParse(input).success).toBe(true);
    expect(publishInput.safeParse({ ...input, websiteUrl: "http://ogrody.example" }).success).toBe(false);
    expect(publishInput.safeParse({ ...input, form: { ...input.form, privacyUrl: "javascript:alert(1)" } }).success).toBe(false);
    expect(publishInput.safeParse({ ...input, ageMin: 60, ageMax: 30 }).success).toBe(false);
    expect(publishInput.safeParse({ ...input, form: { ...input.form, questions: [0, 1, 2, 3] } }).success).toBe(false);
  });
});

describe("the form step", () => {
  it("sends the proposal whole, with keys that read as words in every lead, and its button to the ad's website", () => {
    const body = nativeBody("form", plan(), {});
    expect(body).toMatchObject({ page_id: "5001", name: "Ogrody · 2026-12-17", follow_up_action_url: "https://ogrody.example/oferta", locale: "PL_PL", is_optimized_for_quality: "true" });
    expect(JSON.parse(body.questions)).toEqual([
      { type: "FULL_NAME" },
      { type: "PHONE" },
      { type: "EMAIL" },
      { type: "CUSTOM", key: "jak_duzy_jest_ogrod", label: "Jak duży jest ogród?", options: [{ key: "do_300_m", value: "Do 300 m²" }, { key: "ponad_300_m", value: "Ponad 300 m²" }] },
      { type: "CUSTOM", key: "kiedy_zaczac", label: "Kiedy zacząć?" },
    ]);
    expect(JSON.parse(body.thank_you_page)).toEqual({ title: "Dziękujemy", body: "Oddzwonimy.", button_type: "VIEW_WEBSITE", button_text: "Zobacz realizacje", website_url: "https://ogrody.example/oferta" });
    expect(zernioBody("form", plan({}, { source: "zernio" }), {})).toMatchObject({ pageId: "5001", questions: JSON.parse(body.questions), thankYouWebsiteUrl: "https://ogrody.example/oferta", isOptimizedForQuality: true });
  });

  it("keeps at most 3 custom questions", () => {
    const p = plan();
    const questions = Array.from({ length: 4 }, (_, i) => ({ text: `Q${i}`, kind: "short_answer" as const, options: [] }));
    expect(JSON.parse(nativeBody("form", { ...p, form: { ...p.form, prefill: [], questions } as PublishPlan["form"] }, {}).questions)).toHaveLength(3);
  });
});

describe("request bodies", () => {
  const progress = { image: { id: "ab12cd34ef56ab12", hash: "ab12cd34ef56ab12", url: "https://scontent.fake.fbcdn.net/x.jpg" }, form: { id: "7001" }, campaign: { id: "8001" }, adset: { id: "8002" }, creative: { id: "8003" } };

  it("natively makes every object paused, the ad set optimised for leads on the Page with the budget in offset units", () => {
    const p = plan();
    expect(publishSteps(p)).toEqual(["image", "form", "campaign", "adset", "creative", "ad"]);
    expect(nativeBody("campaign", p, progress)).toEqual({ name: p.campaign.name, objective: "OUTCOME_LEADS", status: "PAUSED", special_ad_categories: "[]", is_adset_budget_sharing_enabled: "false" });
    const adset = nativeBody("adset", p, progress);
    expect(adset).toMatchObject({ campaign_id: "8001", daily_budget: "5050", billing_event: "IMPRESSIONS", optimization_goal: "LEAD_GENERATION", status: "PAUSED", promoted_object: '{"page_id":"5001"}' });
    expect(JSON.parse(adset.targeting)).toEqual({ geo_locations: { countries: ["PL", "DE"] }, age_min: 25, age_max: 55, targeting_automation: { advantage_audience: 0 } });
    expect(nativeBody("ad", p, progress)).toEqual({ name: p.adName, adset_id: "8002", creative: '{"creative_id":"8003"}', status: "PAUSED" });
    expect(JSON.parse(nativeBody("creative", p, progress).object_story_spec)).toEqual({
      page_id: "5001",
      link_data: { image_hash: "ab12cd34ef56ab12", link: "https://ogrody.example/oferta", message: "Chcesz zielony trawnik?", name: "Ogród bez pracy", call_to_action: { type: "SIGN_UP", value: { lead_gen_form_id: "7001" } } },
    });
  });

  it("through Zernio makes the image, the form and one paused lead ad in whole currency units", () => {
    const p = plan({}, { source: "zernio", currency: "EUR" });
    expect(publishSteps(p)).toEqual(["image", "form", "ad"]);
    expect(publishSteps({ ...p, form: { kind: "existing", id: "6001", name: "F" } })).toEqual(["image", "ad"]);
    expect(zernioBody("ad", p, progress)).toMatchObject({ campaignName: p.campaign.name, goal: "lead_generation", status: "PAUSED", budgetAmount: 50.5, budgetType: "daily", leadGenFormId: "7001", imageUrl: progress.image.url, callToAction: "SIGN_UP" });
    expect(zernioBody("ad", { ...p, campaign: { kind: "existing", id: "9001", name: "Leady" } }, progress)).toMatchObject({ existingCampaignId: "9001" });
  });

  it("are the exact bodies WRITE_ROUTES accepts, natively and through Zernio", () => {
    const row = (p: PublishPlan, step: Parameters<typeof nativeBody>[0], source: "native" | "zernio") => ({
      source,
      objectType: step,
      objectId: `0b8f8c53-4f0c-4f43-9a8e-0c8e2f2f0a11:${step}`,
      field: "create" as const,
      after: JSON.stringify(source === "native" ? nativeBody(step, p, progress) : zernioBody(step, p, progress)),
      currency: null,
      idempotencyKey: "k",
      adAccountId: "1001",
    });
    const image = { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), type: "image/jpeg" };
    const native = plan({ instagramId: "17841400000000001", description: "Gwarancja" });
    for (const step of publishSteps(native)) {
      const request = writeRequest(row(native, step, "native"), { appsecretProof: "a".repeat(64), image });
      expect(() => assertWriteAllowed(request), step).not.toThrow();
    }
    expect(writeRequest(row(native, "form", "native"), { appsecretProof: "a".repeat(64) }).path).toBe("/5001/leadgen_forms");
    const zernio = plan({}, { source: "zernio" });
    for (const step of publishSteps(zernio)) {
      const request = writeRequest(row(zernio, step, "zernio"), { zernioAccountId: "zacc_1", image });
      expect(request.headers).toEqual({ "Idempotency-Key": `0b8f8c53-4f0c-4f43-9a8e-0c8e2f2f0a11:${step}` });
      expect(() => assertWriteAllowed(request), step).not.toThrow();
    }
  });
});

describe("zonedMidnight", () => {
  it("is midnight of that day in the zone, in winter and summer time", () => {
    expect(zonedMidnight("2026-01-15", "Europe/Warsaw")).toBe(Date.parse("2026-01-14T23:00:00Z") / 1000);
    expect(zonedMidnight("2026-03-29", "Europe/Warsaw")).toBe(Date.parse("2026-03-28T23:00:00Z") / 1000);
    expect(zonedMidnight("2026-12-18", "America/Los_Angeles")).toBe(Date.parse("2026-12-18T08:00:00Z") / 1000);
  });
});
