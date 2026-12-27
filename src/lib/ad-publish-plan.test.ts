import { describe, expect, it } from "vitest";
import type { CopyPackage } from "@/lib/ad-generator/schema";
import { buildPlan, leftNothing, missingAcknowledgements, nativeBody, publishInput, type PublishInput, type PublishPlan, publishActs, publishSteps, publishWork, zernioBody, zonedMidnight } from "./ad-publish-plan";
import { adsManagerUrl } from "./ads-manager-url";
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
  goal: "leads",
  key: "0b8f8c53-4f0c-4f43-9a8e-0c8e2f2f0a11",
  versionId: "2a5e1d3c-3b1f-4b55-8f0a-5d7c9e0b1a22",
  adIndex: 0,
  imageId: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e44",
  videoId: null,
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
const context: Parameters<typeof buildPlan>[1] = { source: "native", currency: "PLN", timeZone: "Europe/Warsaw", today: "2026-12-17", pkg, language: "pl", existingCampaign: null, existingForm: null, pixel: null, video: null };
const plan = (overrides: Partial<PublishInput> = {}, ctx: Partial<typeof context> = {}): PublishPlan => {
  const built = buildPlan({ ...input, ...overrides }, { ...context, ...ctx });
  if (!built.ok) throw new Error(built.error);
  return built.plan;
};

it("links to an object in Ads Manager, or to the account's list while its id is not known", () => {
  expect(adsManagerUrl("1001", "adset", "8101")).toBe("https://adsmanager.facebook.com/adsmanager/manage/adsets?act=1001&selected_adset_ids=8101");
  expect(adsManagerUrl("1001", "campaign", null)).toBe("https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=1001");
});

describe("leftNothing (a failed ad job)", () => {
  const deleted = { type: "campaign", id: "1", cleanup: "deleted" };
  it("holds only when Zernio accounts for everything the job made", () => {
    for (const createdObjects of [[], [deleted], [deleted, { type: "image", id: "ab", cleanup: "kept" }]]) expect(leftNothing({ stage: "ad", createdObjects })).toBe(true);
    for (const details of [
      null,
      { stage: "ad" },
      { createdObjects: [deleted] },
      { stage: "ad", createdObjects: [deleted, { type: "adset", id: "2", cleanup: "left_behind" }] },
      { stage: "ad", createdObjects: [{ type: "campaign", id: "1", cleanup: "kept" }] },
      { stage: "ad", createdObjects: [], unconfirmedWrite: { type: "ad", parentId: "2" } },
    ])
      expect(leftNothing(details)).toBe(false);
  });
});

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
    expect(form?.kind === "new" && form.questions.map((q) => q.text)).toEqual(["Jak duży jest ogród?", "Kiedy zacząć?"]);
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

describe("an ad for another goal (feature 022)", () => {
  const progress = { image: { id: "ab12cd34ef56ab12", hash: "ab12cd34ef56ab12", url: "https://scontent.fake.fbcdn.net/x.jpg" }, campaign: { id: "8001" }, adset: { id: "8002" }, creative: { id: "8003" } };
  const rest = { ...input, form: undefined };
  const chat = { app: "messenger" as const, greeting: "Dzień dobry!", questions: ["Ile to kosztuje?", "Jak zacząć?"] };
  const goals = {
    traffic: { goal: "traffic", cta: "LEARN_MORE" },
    sales: { goal: "sales", cta: "SHOP_NOW", pixel: { id: "777", event: "PURCHASE" } },
    messenger: { goal: "messages", cta: "MESSAGE_PAGE", chat },
    instagram: { goal: "messages", cta: "INSTAGRAM_MESSAGE", instagramId: "17841400000000001", chat: { ...chat, app: "instagram" } },
    whatsapp: { goal: "messages", cta: "WHATSAPP_MESSAGE", chat: { app: "whatsapp", greeting: "", questions: [] } },
  } satisfies Record<string, Partial<PublishInput>>;
  type Kind = keyof typeof goals;
  const kinds = Object.keys(goals) as Kind[];
  const build = (kind: Kind, source: "native" | "zernio" = "native", over: Partial<PublishInput> = {}) => buildPlan({ ...rest, ...goals[kind], ...over }, { ...context, source, pixel: { id: "777", name: "Sklep" }, pkg: { ...pkg, form: null } });
  const planOf = (kind: Kind, source: "native" | "zernio" = "native") => {
    const built = build(kind, source);
    if (!built.ok) throw new Error(built.error);
    return built.plan;
  };
  const adset = (kind: Kind) => {
    const { optimization_goal, destination_type, promoted_object } = nativeBody("adset", planOf(kind), progress);
    return [optimization_goal, destination_type, promoted_object];
  };
  const post = (kind: Kind) => JSON.parse(nativeBody("creative", planOf(kind), progress).object_story_spec).link_data;

  it("makes no form, natively and through Zernio", () => {
    for (const kind of kinds) {
      expect(publishSteps(planOf(kind))).toEqual(["image", "campaign", "adset", "creative", "ad"]);
      expect(publishSteps(planOf(kind, "zernio"))).toEqual(["image", "ad"]);
    }
  });

  it("natively has the goal's objective, and an ad set optimised for it", () => {
    expect(kinds.map((kind) => nativeBody("campaign", planOf(kind), progress).objective)).toEqual(["OUTCOME_TRAFFIC", "OUTCOME_SALES", "OUTCOME_ENGAGEMENT", "OUTCOME_ENGAGEMENT", "OUTCOME_ENGAGEMENT"]);
    expect(adset("traffic")).toEqual(["LINK_CLICKS", "WEBSITE", undefined]);
    expect(adset("sales")).toEqual(["OFFSITE_CONVERSIONS", "WEBSITE", '{"pixel_id":"777","custom_event_type":"PURCHASE"}']);
    expect(adset("messenger")).toEqual(["CONVERSATIONS", "MESSENGER", '{"page_id":"5001"}']);
    expect(adset("instagram")).toEqual(["CONVERSATIONS", "INSTAGRAM_DIRECT", '{"page_id":"5001"}']);
    expect(adset("whatsapp")).toEqual(["CONVERSATIONS", "WHATSAPP", '{"page_id":"5001"}']);
    for (const kind of kinds) expect(nativeBody("adset", planOf(kind), progress)).toMatchObject({ billing_event: "IMPRESSIONS", status: "PAUSED", daily_budget: "5050" });
  });

  it("natively opens the site, or the chat with its greeting and questions", () => {
    expect(post("traffic")).toMatchObject({ link: "https://ogrody.example/oferta", call_to_action: { type: "LEARN_MORE", value: { link: "https://ogrody.example/oferta" } } });
    expect(post("sales").call_to_action).toEqual({ type: "SHOP_NOW", value: { link: "https://ogrody.example/oferta" } });
    const messenger = post("messenger");
    expect(messenger).toMatchObject({ link: "https://www.facebook.com/5001", call_to_action: { type: "MESSAGE_PAGE", value: { app_destination: "MESSENGER" } } });
    expect(JSON.parse(messenger.page_welcome_message).text_format).toEqual({ customer_action_type: "ice_breakers", message: { text: "Dzień dobry!", ice_breakers: [{ title: "Ile to kosztuje?" }, { title: "Jak zacząć?" }] } });
    expect(post("instagram").call_to_action).toEqual({ type: "INSTAGRAM_MESSAGE", value: { app_destination: "INSTAGRAM_DIRECT" } });
    // Without words of ours Meta greets by itself.
    expect(post("whatsapp")).toEqual({ image_hash: "ab12cd34ef56ab12", link: "https://api.whatsapp.com/send", message: "Chcesz zielony trawnik?", name: "Ogród bez pracy", call_to_action: { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } } });
  });

  it("through Zernio names the goal, or the app a chat opens in", () => {
    const body = (kind: Kind) => zernioBody("ad", planOf(kind, "zernio"), progress);
    expect(body("traffic")).toMatchObject({ goal: "traffic", callToAction: "LEARN_MORE", linkUrl: "https://ogrody.example/oferta", status: "PAUSED" });
    expect(body("sales")).toMatchObject({ goal: "conversions", promotedObject: { pixelId: "777", customEventType: "PURCHASE" }, status: "PAUSED" });
    expect(body("messenger")).toMatchObject({ destinations: ["messenger"], welcomeMessage: { text: "Dzień dobry!", quickReplies: [{ title: "Ile to kosztuje?", payload: "Ile to kosztuje?" }, { title: "Jak zacząć?", payload: "Jak zacząć?" }] }, status: "PAUSED" });
    for (const key of ["goal", "callToAction", "linkUrl", "leadGenFormId"]) expect(body("messenger")).not.toHaveProperty(key);
    expect(body("whatsapp")).not.toHaveProperty("welcomeMessage");
  });

  it("is refused before anything is made when a part of its goal is missing, gone or another one's", () => {
    expect(build("sales", "native", { pixel: undefined })).toEqual({ ok: false, error: "invalid" });
    expect(build("sales", "native", { pixel: { id: "778", event: "PURCHASE" } })).toEqual({ ok: false, error: "not_found" });
    expect(build("messenger", "native", { chat: undefined })).toEqual({ ok: false, error: "invalid" });
    // A chat on Instagram needs the Page's account there.
    expect(build("instagram", "native", { instagramId: null })).toEqual({ ok: false, error: "invalid" });
    expect(build("whatsapp", "native", { cta: "MESSAGE_PAGE" })).toEqual({ ok: false, error: "invalid" });
    expect(build("traffic", "native", { cta: "MESSAGE_PAGE" })).toEqual({ ok: false, error: "invalid" });
    expect(buildPlan({ ...rest, cta: "SHOP_NOW", form: input.form }, context)).toEqual({ ok: false, error: "invalid" });
    expect(buildPlan({ ...rest }, context)).toEqual({ ok: false, error: "invalid" });
    // Zernio's ready questions are shorter than Meta's.
    const long = { ...chat, questions: ["Czy dojeżdżacie do Poznania?"] };
    expect(build("messenger", "native", { chat: long }).ok).toBe(true);
    expect(build("messenger", "zernio", { chat: long })).toEqual({ ok: false, error: "invalid" });
    expect(publishInput.safeParse({ ...rest, ...goals.messenger, chat: { ...chat, questions: [] } }).success).toBe(false);
  });

  it("keeps only the parts of its goal", () => {
    expect(planOf("traffic")).not.toHaveProperty("form");
    const built = build("traffic", "native", { form: input.form, pixel: { id: "777", event: "PURCHASE" }, chat });
    expect(built.ok && [built.plan.form, built.plan.pixel, built.plan.chat]).toEqual([undefined, undefined, undefined]);
  });

  it("gives a lead ad whose texts were written without a form a simple one", () => {
    const built = buildPlan({ ...input, form: { ...input.form, kind: "new", name: "F", privacyUrl: "https://ogrody.example/p", questions: [] } }, { ...context, pkg: { ...pkg, form: null } });
    expect(built.ok && built.plan.form).toMatchObject({ kind: "new", prefill: ["full_name", "phone_number", "email"], questions: [] });
  });

  const written = (source: "native" | "zernio", step: Parameters<typeof nativeBody>[0], fields: Record<string, unknown>) =>
    writeRequest(
      { source, objectType: step, objectId: `0b8f8c53-4f0c-4f43-9a8e-0c8e2f2f0a11:${step}`, field: "create", after: JSON.stringify(fields), currency: null, idempotencyKey: "k", adAccountId: "1001" },
      { ...(source === "native" ? { appsecretProof: "a".repeat(64) } : { zernioAccountId: "zacc_1" }), image: { bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0]), type: "image/jpeg" } },
    );

  it.each(kinds)("has exact bodies WRITE_ROUTES accepts, natively and through Zernio: %s", (kind) => {
    for (const step of publishSteps(planOf(kind))) expect(() => assertWriteAllowed(written("native", step, nativeBody(step, planOf(kind), progress))), step).not.toThrow();
    for (const step of publishSteps(planOf(kind, "zernio"))) expect(() => assertWriteAllowed(written("zernio", step, zernioBody(step, planOf(kind, "zernio"), progress))), step).not.toThrow();
    const { path } = written("zernio", "ad", zernioBody("ad", planOf(kind, "zernio"), progress));
    expect(path).toBe(`/ad-accounts/act_1001/${planOf(kind).goal === "messages" ? "messaging-ads" : "ads"}`);
  });

  it("with an own video shows it, with its cover, in the exact bodies of every goal, natively and through Zernio", () => {
    const video = { id: "8d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f55", durationMs: 12_000 };
    const made = { ...progress, video: { id: "9901" } };
    const lead = plan({ form: { kind: "existing", id: "7001" } }, { existingForm: { id: "7001", name: "F" }, video });
    const plans: PublishPlan[] = [lead, ...kinds.map((kind) => ({ ...planOf(kind), video }))];
    const buttons = plans.map((p) => {
      expect(publishSteps(p)).toEqual(["image", "video", "campaign", "adset", "creative", "ad"]);
      const body = nativeBody("creative", p, made);
      expect(() => assertWriteAllowed(written("native", "creative", body)), p.goal).not.toThrow();
      const story = JSON.parse(body.object_story_spec);
      expect(story).not.toHaveProperty("link_data");
      expect(story.video_data).toMatchObject({ video_id: "9901", image_hash: "ab12cd34ef56ab12", message: "Chcesz zielony trawnik?", title: "Ogród bez pracy" });
      return story.video_data.call_to_action.value;
    });
    const site = { link: "https://ogrody.example/oferta" };
    expect(buttons).toEqual([{ link: "http://fb.me/", lead_gen_form_id: "7001" }, site, site, { app_destination: "MESSENGER" }, { app_destination: "INSTAGRAM_DIRECT" }, { app_destination: "WHATSAPP" }]);
    for (const p of [plan({ form: { kind: "existing", id: "7001" } }, { source: "zernio", existingForm: { id: "7001", name: "F" }, video }), ...kinds.map((kind) => ({ ...planOf(kind, "zernio"), video }))]) {
      expect(publishSteps(p)).toEqual(["image", "video", "ad"]);
      const body = zernioBody("ad", p, made);
      expect(body).toMatchObject({ status: "PAUSED", video: { id: "9901", thumbnailUrl: progress.image.url } });
      expect(body).not.toHaveProperty("imageUrl");
      expect(() => assertWriteAllowed(written("zernio", "ad", body)), p.goal).not.toThrow();
      // One or the other, never both.
      expect(() => assertWriteAllowed(written("zernio", "ad", { ...body, imageUrl: progress.image.url }))).toThrow();
    }
    const data = JSON.parse(nativeBody("creative", lead, made).object_story_spec).video_data;
    const other = (change: object) => () => assertWriteAllowed(written("native", "creative", { name: "R", object_story_spec: JSON.stringify({ page_id: "5001", video_data: { ...data, ...change } }) }));
    expect(other({})).not.toThrow();
    for (const change of [{ image_hash: undefined }, { video_id: undefined }, { image_url: "https://evil.example/x.jpg" }, { call_to_action: { type: "SIGN_UP", value: { link: "https://evil.example", lead_gen_form_id: "7001" } } }]) expect(other(change), JSON.stringify(change)).toThrow();
  });

  it("refuses a body that mixes two goals, switches itself on or carries anything more", () => {
    const sales = nativeBody("adset", planOf("sales"), progress);
    const native = (step: "campaign" | "adset", fields: Record<string, unknown>) => () => assertWriteAllowed(written("native", step, fields));
    expect(native("campaign", { ...nativeBody("campaign", planOf("sales"), progress), objective: "OUTCOME_AWARENESS" })).toThrow();
    expect(native("adset", { ...sales, optimization_goal: "LINK_CLICKS" })).toThrow();
    expect(native("adset", { ...sales, promoted_object: '{"page_id":"5001"}' })).toThrow();
    expect(native("adset", { ...sales, promoted_object: '{"pixel_id":"777","custom_event_type":"LEAD"}' })).toThrow();
    expect(native("adset", { ...sales, status: "ACTIVE" })).toThrow();
    const zernio = (kind: Kind, more: Record<string, unknown>) => () => assertWriteAllowed(written("zernio", "ad", { ...zernioBody("ad", planOf(kind, "zernio"), progress), ...more }));
    expect(zernio("messenger", { status: "ACTIVE" })).toThrow();
    expect(zernio("messenger", { destinations: ["messenger", "whatsapp"] })).toThrow();
    expect(zernio("messenger", { whatsappPhoneNumber: "+48600100200" })).toThrow();
    expect(zernio("sales", { promotedObject: undefined })).toThrow();
    expect(zernio("traffic", { promotedObject: { pixelId: "777", customEventType: "PURCHASE" } })).toThrow();
    expect(zernio("sales", { existingCampaignId: "9001" })).toThrow();
  });
});

describe("zonedMidnight", () => {
  it("is midnight of that day in the zone, in winter and summer time", () => {
    expect(zonedMidnight("2026-01-15", "Europe/Warsaw")).toBe(Date.parse("2026-01-14T23:00:00Z") / 1000);
    expect(zonedMidnight("2026-03-29", "Europe/Warsaw")).toBe(Date.parse("2026-03-28T23:00:00Z") / 1000);
    expect(zonedMidnight("2026-12-18", "America/Los_Angeles")).toBe(Date.parse("2026-12-18T08:00:00Z") / 1000);
  });
});

describe("an ad in an existing ad set", () => {
  const adset = { id: "8101", name: "Polska 25-45", budget: { kind: "daily" as const, units: "5000" }, start: null, end: null, countries: ["PL"], otherPlaces: false, ageMin: 25, ageMax: 45 };
  const made = { image: { id: "ab12cd34ef56ab12", hash: "ab12cd34ef56ab12", url: "https://scontent.fake.fbcdn.net/x.jpg" }, form: { id: "7001" }, creative: { id: "8003" } };
  const place = { campaign: { kind: "existing" as const, id: "9001", adsetId: "8101" }, dailyBudget: "", startDate: "2020-01-01" };
  const ctx = { existingCampaign: { id: "9001", name: "Leady" }, adset };
  const change = (source: "native" | "zernio", body: object) => ({ source, objectType: "ad" as const, objectId: "k:ad", field: "create" as const, after: JSON.stringify(body), currency: null, idempotencyKey: "k", adAccountId: "1001" });
  const sent = (source: "native" | "zernio", body: object) => {
    const request = writeRequest(change(source, body), { appsecretProof: "a".repeat(64), zernioAccountId: "zacc_1" });
    assertWriteAllowed(request);
    return request;
  };

  it("needs no budget or dates of its own and makes no campaign or ad set", () => {
    const p = plan(place, ctx);
    expect(p).toMatchObject({ adset, adsetName: "Polska 25-45", adName: "Leady · Ogród bez pracy", campaign: { kind: "existing", id: "9001" } });
    expect(publishSteps(p)).toEqual(["image", "form", "creative", "ad"]);
    expect(publishSteps({ ...p, source: "zernio", form: { kind: "existing", id: "7001", name: "F" } })).toEqual(["image", "ad"]);
    expect(buildPlan({ ...input, ...place }, { ...context, ...ctx, adset: null })).toEqual({ ok: false, error: "not_found" });
    expect(buildPlan({ ...input, ...place }, { ...context, ...ctx, adset: { ...adset, id: "8102" } })).toEqual({ ok: false, error: "not_found" });
  });

  it("natively names the ad set in the ad", () => {
    const body = nativeBody("ad", plan(place, ctx), made);
    expect(body).toEqual({ name: "Leady · Ogród bez pracy", adset_id: "8101", creative: '{"creative_id":"8003"}', status: "PAUSED" });
    expect(sent("native", body).path).toBe("/act_1001/ads");
  });

  it("through Zernio sends the ad alone, for every goal, and nothing the ad set has already", () => {
    const own = { name: "Leady · Ogród bez pracy", adSetId: "8101", status: "PAUSED", imageUrl: "https://scontent.fake.fbcdn.net/x.jpg", body: "Chcesz zielony trawnik?", headline: "Ogród bez pracy", pageId: "5001" };
    const body = (change: Partial<PublishInput>) => zernioBody("ad", plan({ ...place, ...change }, { ...ctx, source: "zernio" }), made);
    const linkUrl = "https://ogrody.example/oferta";
    expect(body({})).toEqual({ ...own, callToAction: "SIGN_UP", linkUrl, leadGenFormId: "7001" });
    expect(body({ goal: "traffic", cta: "LEARN_MORE", form: undefined })).toEqual({ ...own, callToAction: "LEARN_MORE", linkUrl });
    // Sales are counted by the ad set's own pixel.
    expect(body({ goal: "sales", cta: "SHOP_NOW", form: undefined })).toEqual({ ...own, callToAction: "SHOP_NOW", linkUrl });
    const chat = body({ goal: "messages", cta: "MESSAGE_PAGE", form: undefined, chat: { app: "messenger", greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] } });
    expect(chat).toEqual({ ...own, destinations: ["messenger"], welcomeMessage: { text: "Dzień dobry!", quickReplies: [{ title: "Ile to kosztuje?", payload: "Ile to kosztuje?" }] } });
    expect(sent("zernio", body({})).path).toBe("/ad-accounts/act_1001/ads");
    expect(sent("zernio", body({ goal: "traffic", cta: "LEARN_MORE", form: undefined })).path).toBe("/ad-accounts/act_1001/ads");
    expect(sent("zernio", chat).path).toBe("/ad-accounts/act_1001/messaging-ads");
  });

  it("shows an own video in place of the picture, natively and through Zernio, with a form and with a chat", () => {
    const video = { id: "8d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f55", durationMs: 12_000 };
    const progress = { ...made, video: { id: "9901" } };
    const chat = { goal: "messages" as const, cta: "MESSAGE_PAGE" as const, form: undefined, chat: { app: "messenger" as const, greeting: "Dzień dobry!", questions: ["Ile to kosztuje?"] } };
    for (const [over, steps, value, path] of [
      [{}, ["form"], { link: "http://fb.me/", lead_gen_form_id: "7001" }, "ads"],
      [chat, [], { app_destination: "MESSENGER" }, "messaging-ads"],
    ] as const) {
      const native = plan({ ...place, ...over }, { ...ctx, video });
      expect(publishSteps(native)).toEqual(["image", "video", ...steps, "creative", "ad"]);
      expect(nativeBody("ad", native, progress)).toMatchObject({ adset_id: "8101", status: "PAUSED" });
      expect(JSON.parse(nativeBody("creative", native, progress).object_story_spec).video_data).toMatchObject({ video_id: "9901", image_hash: made.image.hash, call_to_action: { value } });

      const zernio = plan({ ...place, ...over }, { ...ctx, source: "zernio", video });
      expect(publishSteps(zernio)).toEqual(["image", "video", ...steps, "ad"]);
      const body = zernioBody("ad", zernio, progress);
      expect(body).toMatchObject({ adSetId: "8101", status: "PAUSED", video: { id: "9901", thumbnailUrl: made.image.url } });
      expect(body).not.toHaveProperty("imageUrl");
      expect(sent("zernio", body).path).toBe(`/ad-accounts/act_1001/${path}`);
      for (const extra of [{ imageUrl: made.image.url }, { video: undefined }, { video: { id: "9901" } }, { budgetAmount: 10 }]) expect(() => sent("zernio", { ...body, ...extra }), JSON.stringify(extra)).toThrow(/not an allowed change/);
    }
  });

  it("is on the write list only paused and without a budget, audience, goal or campaign beside the ad set", () => {
    const body = zernioBody("ad", plan(place, { ...ctx, source: "zernio" }), made);
    for (const extra of [{ status: "ACTIVE" }, { budgetAmount: 10 }, { countries: ["PL"] }, { goal: "lead_generation" }, { existingCampaignId: "9001" }, { adSetStatus: "ACTIVE" }]) {
      expect(() => sent("zernio", { ...body, ...extra }), JSON.stringify(extra)).toThrow(/not an allowed change/);
    }
    expect(() => sent("native", { ...nativeBody("ad", plan(place, ctx), made), status: "ACTIVE" })).toThrow(/not an allowed change/);
  });

  describe("with parameters of its address (feature 035)", () => {
    const urlTags = [{ key: "utm_source", value: "{{site_source_name}}" }, { key: "utm_campaign", value: "wiosna%20{{campaign.name}}+2" }];
    const site = { ...place, goal: "traffic" as const, cta: "LEARN_MORE" as const, form: undefined };
    const pairs = [{ key: "utm_source", value: "{{site_source_name}}" }, { key: "utm_campaign", value: "wiosna {{campaign.name}} 2" }];
    const creative = (body: object) => {
      const request = writeRequest({ ...change("native", body), objectType: "creative" as const }, { appsecretProof: "a".repeat(64) });
      assertWriteAllowed(request);
      return request.body;
    };
    const both = (over: Partial<PublishInput>) => ({ native: nativeBody("creative", plan({ ...site, ...over }, ctx), made), zernio: zernioBody("ad", plan({ ...site, ...over }, { ...ctx, source: "zernio" }), made) });

    it("sends them beside a body that is otherwise the same to the letter, as one text natively and as pairs through Zernio", () => {
      const [without, none, tagged] = [both({}), both({ urlTags: [] }), both({ urlTags })];
      const story = '{"page_id":"5001","link_data":{"image_hash":"ab12cd34ef56ab12","link":"https://ogrody.example/oferta","message":"Chcesz zielony trawnik?","name":"Ogród bez pracy","call_to_action":{"type":"LEARN_MORE","value":{"link":"https://ogrody.example/oferta"}}}}';
      expect(JSON.stringify(without.native)).toBe(JSON.stringify({ name: "Leady · Ogród bez pracy", object_story_spec: story }));
      expect(JSON.stringify(none)).toBe(JSON.stringify(without));
      expect(tagged.native).toEqual({ ...without.native, url_tags: "utm_source={{site_source_name}}&utm_campaign=wiosna%20{{campaign.name}}+2" });
      expect(tagged.zernio).toEqual({ ...without.zernio, tracking: { urlTags: pairs } });
      expect(creative(tagged.native)).toMatchObject(tagged.native);
      expect(sent("zernio", tagged.zernio).body).toEqual(tagged.zernio);
      const video = nativeBody("creative", plan({ ...site, urlTags }, { ...ctx, video: { id: "8d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f55", durationMs: 12_000 } }), { ...made, video: { id: "9901" } });
      expect(creative(video)).toMatchObject({ url_tags: tagged.native.url_tags });
    });

    it("adds none the address has already, whatever its letters", () => {
      const over = { websiteUrl: "https://ogrody.example/oferta?UTM_source=www", urlTags };
      expect(plan({ ...site, ...over }, ctx).urlTags).toEqual([urlTags[1]]);
      expect(plan({ ...site, ...over, urlTags: [urlTags[0]] }, ctx)).not.toHaveProperty("urlTags");
    });

    it("are refused for a form and a chat, in the plan and on the write list", () => {
      const chat = { ...place, goal: "messages" as const, cta: "MESSAGE_PAGE" as const, form: undefined, chat: { app: "messenger" as const, greeting: "", questions: [] } };
      for (const over of [place, chat]) {
        expect(buildPlan({ ...input, ...over, urlTags }, { ...context, ...ctx })).toEqual({ ok: false, error: "invalid" });
        for (const video of [null, { id: "8d2e3f4a-5b6c-4d7e-9f8a-0b1c2d3e4f55", durationMs: 12_000 }]) {
          const body = nativeBody("creative", plan(over, { ...ctx, video }), { ...made, video: { id: "9901" } });
          expect(() => creative(body)).not.toThrow();
          expect(() => creative({ ...body, url_tags: "utm_source=meta" })).toThrow();
        }
        const body = zernioBody("ad", plan(over, { ...ctx, source: "zernio" }), made);
        expect(() => sent("zernio", { ...body, tracking: { urlTags: pairs } })).toThrow(/not an allowed change/);
      }
    });

    it("widen the write list by nothing else", () => {
      const { native, zernio } = both({ urlTags });
      for (const url_tags of ["", "utm_source", "=meta", "utm_source=a b", "utm_source=a#b", "utm_source=a&utm_source=b", "utm_source={{lead.email}}", "utm_source=https://zly.example", "utm_source=https%3A%2F%2Fzly.example", `utm_source=${"a".repeat(490)}`]) {
        expect(() => creative({ ...native, url_tags }), url_tags).toThrow();
      }
      for (const extra of [{ asset_feed_spec: "{}" }, { degrees_of_freedom_spec: "{}" }, { url_tags: { utm_source: "a" } }, { object_story_spec: "{" }]) expect(() => creative({ ...native, ...extra }), JSON.stringify(extra)).toThrow();
      for (const extra of [{ tracking: {} }, { tracking: { urlTags: [] } }, { tracking: { urlTags: pairs, pixelId: "777" } }, { tracking: { urlTags: [pairs[0], pairs[0]] } }, { tracking: { urlTags: [{ key: "a b", value: "c" }] } }, { tracking: { urlTags: [{ key: "a", value: "{{lead.email}}" }] } }, { bodies: ["a", "b"] }, { headlines: ["a", "b"] }]) {
        expect(() => sent("zernio", { ...zernio, ...extra }), JSON.stringify(extra)).toThrow(/not an allowed change/);
      }
    });
  });

  it("carries the name a member gave it", () => {
    expect(plan({ ...place, adName: "Wiosna, trawnik" }, ctx).adName).toBe("Wiosna, trawnik");
  });
});

it.each([
  ["running", "2026-12-27T12:10:00Z", "making"],
  ["failed", "2026-12-27T12:10:00Z", "working"],
  ["created", "2026-12-27T12:10:00Z", "working"],
  ["deleted", "2026-12-27T12:10:00Z", null],
  ["running", "2026-12-27T11:59:59Z", null],
  ["failed", null, null],
] as const)("a %s publish with its lease until %s: %s", (state, until, work) => expect(publishWork({ state, runningUntil: until && new Date(until) }, new Date("2026-12-27T12:00:00Z"))).toBe(work));

describe("publishActs", () => {
  type Publish = Parameters<typeof publishActs>[0];
  // state, code, work, holds the draft, refused, something made | what stands on the page
  const rows: [Publish["state"], string | null, Publish["work"], boolean, string | null, boolean, string][] = [
    ["running", null, "making", true, null, false, ""],
    ["running", null, null, false, null, false, "continue fields"],
    ["running", null, null, false, "publish_too_old", false, "fields"],
    ["running", null, null, true, null, false, "continue next check"],
    ["running", null, null, true, null, true, "continue delete next"],
    ["running", null, null, true, "publish_too_old", true, "delete next"],
    ["failed", null, null, false, null, false, "continue fields"],
    ["failed", "video_processing", null, false, null, false, "continue fields"],
    ["failed", "video_processing", null, false, "publish_too_old", false, "fields"],
    ["failed", "publish_waiting", null, true, null, false, "continue next check"],
    ["failed", "zernio_unavailable", null, true, null, false, "continue next check"],
    ["failed", "zernio_unavailable", null, false, "publish_too_old", false, "fields check"],
    ["failed", "zernio_unavailable", null, true, "publish_not_yours", false, "next check"],
    ["failed", "outcome_unknown", null, false, null, false, "fields check"],
    ["failed", "publish_parts_left", null, false, null, false, "fields check"],
    ["failed", "adset_changed", null, false, null, false, "fields"],
    ["failed", null, null, true, null, true, "continue delete next"],
    ["failed", "change_unknown", null, true, "publish_too_old", true, "delete next"],
    ["failed", null, "working", true, null, true, ""],
    ["created", null, null, true, null, true, "delete next"],
    ["created", "creative_differs", null, true, "publish_too_old", true, "delete next"],
    ["created", null, "working", true, null, true, ""],
    ["deleted", null, null, false, null, false, "fields"],
    ["deleted", "objects_missing", null, false, "publish_too_old", true, "fields"],
  ];
  it.each(rows)("%s, %s, work %s, holds %s, %s, made %s: %s", (state, errorCode, work, holds, continueRefused, made, expected) => {
    const { canContinue, canDelete, fields, next, mayExist } = publishActs({ id: "p", state, errorCode, work, madeBy: holds ? "p" : null, replacedBy: null, continueRefused, objects: made ? [{ type: "ad" }] : [] });
    expect([canContinue && "continue", canDelete && "delete", fields && "fields", next && "next", mayExist && "check"].filter(Boolean).join(" ")).toBe(expected);
  });
  it("another publish holds the draft: neither its fields nor a second ad", () => {
    expect(publishActs({ id: "p", state: "failed", errorCode: null, work: null, madeBy: "other", replacedBy: null, continueRefused: null, objects: [] })).toMatchObject({ canContinue: false, fields: false, next: false, finished: "other", mayExist: false });
  });
  it("a later try made its ad, and the draft moved on: that ad, and the fields of the next one", () => {
    expect(publishActs({ id: "p", state: "failed", errorCode: null, work: null, madeBy: null, replacedBy: "later", continueRefused: "already_made", objects: [] })).toMatchObject({ canContinue: false, fields: true, next: false, finished: "later" });
  });
});
