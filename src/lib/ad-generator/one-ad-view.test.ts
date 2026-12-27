import { describe, expect, it } from "vitest";
import { aiMayFill, ctaOf, missingOf, oneAdFields, type OneAdFields, ownWords } from "./one-ad-view";

const imageId = "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e44";
const fields: OneAdFields = { description: "", texts: ["Tekst"], headlines: ["Nagłówek"], addition: "", cta: null, media: { imageId, videoId: null }, pageId: "5001", instagramId: null, formId: "6001", websiteUrl: "https://a.pl", greeting: "", questions: [], urlTags: [], name: "" };
const at = { goal: "leads" as const, chatApp: null, account: { source: "native" as const }, pictures: [{ id: imageId, status: "done" as const, error: null, own: true }] };

describe("what an ad on one screen lacks (feature 035)", () => {
  it("is asked for by its goal", () => {
    expect(missingOf(fields, at)).toEqual({});
    expect(missingOf({ ...fields, texts: [" "], formId: null, websiteUrl: "" }, at)).toEqual({ texts: "required", formId: "required" });
    const site = { ...at, goal: "sales" as const };
    expect(missingOf({ ...fields, formId: null }, site)).toEqual({});
    expect(missingOf({ ...fields, websiteUrl: "", urlTags: [{ key: "", value: "" }] }, site)).toEqual({ websiteUrl: "required", urlTags: "invalid" });
  });

  it("of a chat are both parts of its greeting or none, no longer than its way to Meta takes", () => {
    const chat = { ...at, goal: "messages" as const, chatApp: "instagram" as const };
    const talks = { ...fields, instagramId: "17841", greeting: "Dzień dobry!", questions: ["Ile kosztuje nawadnianie?"] };
    expect(missingOf(talks, chat)).toEqual({});
    expect(missingOf(talks, { ...chat, account: { source: "zernio" } })).toEqual({ questions: "invalid" });
    expect(missingOf({ ...talks, questions: [" "] }, chat)).toEqual({ questions: "required" });
    expect(missingOf({ ...talks, greeting: "", instagramId: null }, chat)).toEqual({ greeting: "required", instagramId: "required" });
  });

  it("is a picture until it is drawn", () => {
    for (const pictures of [[], [{ ...at.pictures[0], status: "pending" as const }], [{ ...at.pictures[0], status: "failed" as const }]]) expect(missingOf(fields, { ...at, pictures })).toEqual({ media: "not_ready" });
    expect(missingOf({ ...fields, media: { imageId, videoId: imageId } }, { ...at, pictures: [] })).toEqual({});
  });
});

it("texts come as Postgres can store them, with the spaces somebody is still typing after", () => {
  const [bad, good] = ["Trawnik\0 \ud83c ", "Trawnik \ufffd "];
  const words = (word: string) => ({ ...fields, description: word, texts: [word], headlines: [word], addition: word, websiteUrl: word, greeting: word, questions: [word], urlTags: [{ key: word, value: word }], name: word });
  expect(oneAdFields.parse(words(bad))).toEqual(words(good));
  expect(ownWords.parse({ texts: [bad], headlines: [bad] })).toEqual({ texts: [good], headlines: [good] });
});

it("the AI fills what is empty or its own, and a button the goal does not take gives way to the goal's first", () => {
  expect((["texts", "addition", "cta"] as const).map((field) => aiMayFill(fields, {}, field))).toEqual([false, true, true]);
  expect(aiMayFill(fields, { texts: "ai" }, "texts")).toBe(true);
  expect(aiMayFill(fields, { texts: "corrected" }, "texts")).toBe(false);
  expect([ctaOf("traffic", "shop_now"), ctaOf("leads", "shop_now"), ctaOf("messages", null)]).toEqual(["shop_now", "apply_now", "send_message"]);
});
