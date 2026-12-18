import { randomBytes } from "node:crypto";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, adAccount, adAccountGoal, adBrief, adCopyVersion, appSetting, generationCost, managerBuild, managerOffer, managerOfferAudit } from "@/db/schema";
import { aiJson, type AiJsonInput } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { createBuild, getBuild, saveBuildCopy } from "@/lib/manager/builder";
import { auditOffer, latestAudit, latestOffer, offerFor, saveOffer } from "@/lib/manager/offer";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// Feature 019 phase B: offers (latest wins, default fallback), the audit and the builder's drafts, with the AI as a
// stubbed OpenRouter call through the real `aiJson` (so every answer is metered in `generation_cost`). Owns ad
// account 4190 and the manager_offer / manager_build tables.
const ACCOUNT = "4190";
let memberId: string;

const AUDIT = {
  scores: Object.fromEntries(["dreamOutcome", "likelihood", "timeDelay", "effort", "guarantee", "scarcityUrgency", "bonuses", "naming"].map((k, i) => [k, { score: i + 2, improvement: `Popraw ${k}.` }])),
  magicName: "Ogród bez pracy w 1 dzień",
  callouts: ["Masz ogród?", "Właściciele domów: to dla was.", "Koniec z kosiarką!"],
};
const concept = (callout: string, angle: string, headline: string) => ({
  callout,
  angle,
  hook: "Właściciele domów z ogrodem",
  primaryText: "Właściciele domów z ogrodem: trawnik bez kosiarki w jeden dzień. Zostaw kontakt.",
  headline,
  description: "Wycena gratis",
  cta: "get_quote",
  image: { concept: "Rodzina na tarasie, w tle równy trawnik.", onImageText: "Ogród bez pracy", style: "" },
  compliance: [],
});
const concepts = (ads: ReturnType<typeof concept>[]) => ({
  analysis: null,
  hooks: Array.from({ length: 6 }, (_, i) => ({ type: "label", text: `Hook ${i}`, bucket: "new" })),
  ads,
  form: { type: "more_volume", reason: "volume", intro: { headline: "Ogród", text: "Zostaw kontakt" }, prefill: ["email"], questions: [], thankYou: { headline: "Dzięki", text: "Zadzwonimy", cta: "Strona" } },
});
const DISTINCT = concepts([concept("question", "Co: efekt", "Ogród bez pracy w jeden dzień i bez kosiarki na zawsze"), concept("label", "Kto: sąsiedzi", "400 ogrodów"), concept("list", "Kiedy: rano", "3 kroki")]);

/** The real `aiJson` with OpenRouter answering `answers` in turn; records what the AI was sent. */
function stub(answers: unknown[]) {
  const sent: string[] = [];
  const call = vi.fn(async (input: { user: string }) => {
    sent.push(input.user);
    return { ok: true as const, value: { text: JSON.stringify(answers.shift()), cost: 0.004 } };
  });
  const ask = <T,>(input: AiJsonInput<T>) => aiJson(input, { call });
  return { ask: ask as typeof aiJson, call, sent };
}

async function clean() {
  await db.execute(sql`delete from manager_build; delete from manager_offer_audit; delete from manager_offer; delete from ad_brief where name like 'Kreator ·%';
    delete from ad_account where id in ('4190', '4192'); delete from app_setting where name in ('ai_text', 'openrouter')`);
}

beforeAll(async () => {
  await clean();
  const member = await createMember(`offer.${randomBytes(4).toString("hex")}@db-test.example`, "Offer Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
});

beforeEach(async () => {
  await clean();
  await db.insert(adAccount).values({ id: ACCOUNT, name: "Konto oferty", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true });
  const value = JSON.stringify({ key: encryptSecret("sk-or-v1-test-0000", "app_setting:openrouter:key"), last4: "0000", sttModel: "a/b", llmModel: "a/c", budgetUsd: 10 });
  await db.insert(appSetting).values([
    { name: "openrouter", value },
    { name: "ai_text", value: JSON.stringify({ provider: "openrouter", model: "google/gemini-3.8-flash" }) },
  ]);
});

afterAll(clean);

describe("offers", () => {
  it("keeps every save as a row: the latest wins, an account without its own falls back to the team default", async () => {
    expect(await saveOffer(memberId, null, { offer: "Domyślna oferta ogrodu" })).toMatchObject({ ok: true });
    expect((await offerFor(ACCOUNT))?.offer.offer).toBe("Domyślna oferta ogrodu");
    await saveOffer(memberId, ACCOUNT, { offer: "Pierwsza wersja", price: "1900 zł" });
    const second = await saveOffer(memberId, ACCOUNT, { offer: "Druga wersja", guarantee: "30 dni" });
    expect(second.ok && (await offerFor(ACCOUNT))?.id).toBe(second.ok && second.id);
    expect((await latestOffer(ACCOUNT))?.offer).toMatchObject({ offer: "Druga wersja", guarantee: "30 dni", price: "", language: "pl" });
    expect((await latestOffer(null))?.offer.offer).toBe("Domyślna oferta ogrodu");
    expect(await db.$count(managerOffer)).toBe(3);
    const events = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.type, "offer_saved")).orderBy(desc(accountEvent.createdAt)).limit(1);
    expect(events[0].detail).toBe("Konto oferty · Druga wersja");
  });

  it("refuses an offer without text, over-long fields and an account that is not tracked", async () => {
    expect(await saveOffer(memberId, ACCOUNT, { offer: "x" })).toEqual({ ok: false, error: "invalid" });
    expect(await saveOffer(memberId, ACCOUNT, { offer: "Oferta", price: "x".repeat(301) })).toEqual({ ok: false, error: "invalid" });
    expect(await saveOffer(memberId, "4191", { offer: "Oferta" })).toEqual({ ok: false, error: "invalid" });
    expect(await db.$count(managerOffer)).toBe(0);
  });
});

describe("the audit", () => {
  it("stores the scorecard with the offer as it was, the model and the cost metered as `audit`; the AI sees only the offer", async () => {
    const saved = await saveOffer(memberId, ACCOUNT, { offer: "Automatyczne nawadnianie", proof: "400 ogrodów" });
    if (!saved.ok) throw new Error("offer");
    const { ask, sent } = stub([AUDIT]);
    const result = await auditOffer(memberId, saved.id, { ask });
    expect(result.ok).toBe(true);
    expect(sent[0]).toMatch(/^TASK: offer_audit\n/);
    expect(sent[0]).toContain('Proof: "400 ogrodów"');
    const audit = await latestAudit(ACCOUNT);
    expect(audit).toMatchObject({ offerId: saved.id, model: "google/gemini-3.8-flash", cost: 0.004, result: { magicName: "Ogród bez pracy w 1 dzień" } });
    expect(audit?.result.scores.naming.score).toBe(9);
    const [row] = await db.select({ offer: managerOfferAudit.offer, provider: managerOfferAudit.provider }).from(managerOfferAudit);
    expect(row).toMatchObject({ provider: "openrouter", offer: { offer: "Automatyczne nawadnianie" } });
    const [cost] = await db.select().from(generationCost).orderBy(desc(generationCost.createdAt)).limit(1);
    expect(cost).toMatchObject({ kind: "audit", provider: "openrouter", memberId, cost: "0.004000" });
    expect(await latestAudit(null)).toBeNull();
  });

  it("stores nothing when the answer stays invalid after the repair (a score of 11)", async () => {
    const saved = await saveOffer(memberId, null, { offer: "Oferta domyślna" });
    if (!saved.ok) throw new Error("offer");
    const bad = { ...AUDIT, scores: { ...AUDIT.scores, guarantee: { score: 11, improvement: "x" } } };
    const { ask, call } = stub([bad, bad]);
    expect(await auditOffer(memberId, saved.id, { ask })).toEqual({ ok: false, error: "ai_invalid" });
    expect(call).toHaveBeenCalledTimes(2);
    expect(await db.$count(managerOfferAudit)).toBe(0);
    expect(await auditOffer(memberId, "not-an-id", { ask })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("the builder", () => {
  const start = async (answers: unknown[]) => {
    await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "20.00", monthlyLeadGoal: 150, dailySpendCap: "90.00" });
    const offer = await saveOffer(memberId, null, { offer: "Automatyczne nawadnianie ogrodu", offerName: "Ogród bez pracy" });
    if (!offer.ok) throw new Error("offer");
    const s = stub(answers);
    const input = { accountId: ACCOUNT, offerId: offer.id, monthlyLeads: 150, targetCpl: 20, countries: ["PL"], ageMin: 25, ageMax: 60 };
    return { ...s, offer, result: await createBuild(memberId, input, { ask: s.ask }) };
  };

  it("works the budget back from the goal (capped), stores the concepts as a generator version and a draft, metered as `builder`", async () => {
    const { result, sent, offer } = await start([DISTINCT]);
    if (!result.ok) throw new Error(result.error);
    expect(sent[0]).toMatch(/^TASK: campaign_concepts\n/);
    expect(sent[0]).toContain("Goal (data): 150 leads a month at about 20 PLN each.");
    const build = await getBuild(result.id);
    expect(build?.inputs).toMatchObject({ offerId: offer.id, countries: ["PL"], currency: "PLN", budget: { capped: true, daily: 90, dailyCap: 90 } });
    expect(build?.inputs.budget.uncapped).toBe(Math.ceil(3600 / (build?.inputs.budget.days ?? 30)));
    expect(build?.perAdset).toBe(30);
    expect(build?.concepts).toEqual([
      { callout: "question", angle: "Co: efekt" },
      { callout: "label", angle: "Kto: sąsiedzi" },
      { callout: "list", angle: "Kiedy: rano" },
    ]);
    // The generator's limits: a 40-character headline at most.
    expect(build?.pkg.ads[0].headline.length).toBeLessThanOrEqual(40);
    expect(build?.flags).toContainEqual({ ad: 0, field: "headline", message: "trimmed" });
    const [brief] = await db.select({ name: adBrief.name, brief: adBrief.brief }).from(adBrief).where(eq(adBrief.id, build?.inputs.briefId ?? ""));
    expect(brief).toMatchObject({ name: "Kreator · Ogród bez pracy", brief: { offer: "Automatyczne nawadnianie ogrodu" } });
    const [cost] = await db.select().from(generationCost).orderBy(desc(generationCost.createdAt)).limit(1);
    expect(cost).toMatchObject({ kind: "builder", provider: "openrouter", cost: "0.004000" });
  });

  it("refuses look-alike concepts (one callout type twice) after the repair: no brief, no draft", async () => {
    const alike = concepts([concept("question", "A", "Jeden"), concept("question", "B", "Dwa"), concept("label", "C", "Trzy")]);
    const { result } = await start([alike, alike]);
    expect(result).toEqual({ ok: false, error: "ai_invalid" });
    expect(await db.$count(managerBuild)).toBe(0);
    expect(await db.$count(adBrief, sql`name like 'Kreator ·%'`)).toBe(0);
  });

  it("an edit makes a new version the draft follows; the concept count cannot change", async () => {
    const { result } = await start([DISTINCT]);
    if (!result.ok) throw new Error(result.error);
    const before = await getBuild(result.id);
    if (!before) throw new Error("build");
    const edited = { ...before.pkg, ads: before.pkg.ads.map((a, i) => (i === 1 ? { ...a, headline: "Nowy nagłówek" } : a)) };
    expect(await saveBuildCopy(memberId, result.id, edited)).toEqual({ ok: true });
    const after = await getBuild(result.id);
    expect(after?.inputs.versionId).not.toBe(before.inputs.versionId);
    expect(after?.pkg.ads[1].headline).toBe("Nowy nagłówek");
    const [version] = await db.select({ edited: adCopyVersion.edited }).from(adCopyVersion).where(eq(adCopyVersion.id, after?.inputs.versionId ?? ""));
    expect(version.edited).toBe(true);
    expect(await saveBuildCopy(memberId, result.id, { ...before.pkg, ads: before.pkg.ads.slice(0, 2) })).toEqual({ ok: false, error: "invalid" });
  });

  it("refuses an offer of another account and an untracked account", async () => {
    const other = { id: "4192", name: "Inne", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true };
    await db.insert(adAccount).values(other);
    const offer = await saveOffer(memberId, other.id, { offer: "Oferta innego konta" });
    if (!offer.ok) throw new Error("offer");
    const { ask, call } = stub([DISTINCT]);
    const input = { accountId: ACCOUNT, offerId: offer.id, monthlyLeads: 10, targetCpl: 20, countries: ["PL"], ageMin: 18, ageMax: 65 };
    expect(await createBuild(memberId, input, { ask })).toEqual({ ok: false, error: "not_found" });
    expect(await createBuild(memberId, { ...input, accountId: "4193" }, { ask })).toEqual({ ok: false, error: "not_found" });
    expect(call).not.toHaveBeenCalled();
    await db.delete(adAccount).where(eq(adAccount.id, other.id));
  });
});
