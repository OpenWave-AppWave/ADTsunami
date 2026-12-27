import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adAccountGoal, adChange, adDay, adMedia, adset, appSetting, campaign, campaignChatTurn, generationCost, lead, leadRecording, metaConnection } from "@/db/schema";
import { adAnalysis, parseAnalysisFilters } from "@/lib/ad-analysis";
import { saveRunwareKey, setRunwareBudget } from "@/lib/ad-generator/service";
import { DEFAULT_SCORE_RULES } from "@/lib/ad-score-rules";
import { syncWindow } from "@/lib/ads-sync";
import { reserveCost } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { pruneOld } from "@/lib/notifications";
import { addDays } from "@/lib/report-period";
import type { messages, MessageOutcome } from "@/lib/runware";
import { eraseLead } from "@/lib/leads";
import { createMember, deactivateMember, reactivateMember, type Tx } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";
import { signedIn } from "@/test/signed-in";
import { markerOf } from "./answer";
import { askCampaign, chatOf, type ChatQuestion, MAX_CHAT_USD, QUESTIONS_PER_HOUR, removeChat, runAnswer, stopAnswer, waitingQuestions } from "./chat";
import { buildContext, FIGURES, readSources } from "./context";
import { eraseFromChats } from "./hide";

// Feature 033. Claude is a stub that writes as far as a test lets it; any real request fails the test.
const ACCOUNT = "3301";
const CAMPAIGN = "33011";
const today = syncWindow("Europe/Warsaw").until;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
let memberId: string;

const newMember = async () => {
  const made = await createMember(`chat.${randomBytes(4).toString("hex")}@db-test.example`, "Chat Tester", "db-test-password-1234");
  if (!made.ok) throw new Error("member");
  return made.userId;
};

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("no request may be made"))));
  await db.execute(sql`delete from generation_cost; delete from lead; delete from ad_day; delete from ad; delete from adset; delete from campaign; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(inArray(appSetting.name, ["runware", "openrouter", "ai_text"]));
  // Of its own for each test: the hourly limit counts per member.
  memberId = await newMember();
  expect(await saveRunwareKey("runware-test-key-0001", 20, await signedIn(memberId), async () => ({ ok: true, value: null }))).toEqual({ ok: true });
  const connectionId = randomUUID();
  await db.insert(metaConnection).values({ id: connectionId, kind: "native", label: "Meta", appId: "1234567890", secret: "a".repeat(32), canWrite: true });
  await db.insert(adAccount).values([
    { id: ACCOUNT, name: "Ogrody", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, connectionId, storedSince: addDays(today, -60), lastSyncedAt: new Date() },
    { id: "3302", name: "Inne", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true },
  ]);
  await db.insert(adAccountGoal).values({ adAccountId: ACCOUNT, targetCpl: "40" });
  await db.insert(campaign).values([
    { id: CAMPAIGN, adAccountId: ACCOUNT, name: "Zima", status: "active", objective: "OUTCOME_LEADS" },
    { id: "33012", adAccountId: ACCOUNT, name: "Lato", status: "active", objective: "OUTCOME_LEADS" },
  ]);
  await db.insert(adset).values([
    { id: "331", campaignId: CAMPAIGN, adAccountId: ACCOUNT, name: "Polska", ownStatus: "active", dailyBudget: "50.00" },
    { id: "332", campaignId: CAMPAIGN, adAccountId: ACCOUNT, name: "Śląsk", ownStatus: "active", dailyBudget: "30.00" },
  ]);
  await db.insert(ad).values([0, 1, 2, 3, 4, 5].map((n) => ({ id: `34${n}`, adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: n < 3 ? "331" : "332", name: `Reklama ${n}`, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
  // The first ad spent most. The last one is for a form nobody read, once `knowLeads` is over.
  await db.insert(adDay).values([0, 1, 2, 3, 4, 5].flatMap((n) => [1, 10].map((back) => ({ adId: `34${n}`, day: addDays(today, -back), adAccountId: ACCOUNT, campaignId: CAMPAIGN, adsetId: n < 3 ? "331" : "332", spend: String(120 - n * 20), impressions: BigInt(1000), clicks: BigInt(20), linkClicks: BigInt(10) }))));
  const came = (n: number, adId: string, back: number, over: object = {}) => ({ metaLeadId: `33${n}`, source: "native" as const, adId, adsetId: "331", campaignId: CAMPAIGN, adAccountId: ACCOUNT, formId: "3001", createdTime: new Date(Date.now() - back * 86_400_000), fullName: `Osoba Testowa${"abcdefg"[n]}`, ...over });
  await db.insert(lead).values([came(0, "340", 1), came(1, "340", 1, { qualifiedAt: new Date(), stage: "won", value: "900", currency: "PLN" }), came(2, "341", 10, { fullName: "Grażyna Wrzesińska", email: "grazyna@klient.example", phone: "+48600100200" })]);
  await knowLeads();
  await db.update(ad).set({ creativeFetchedAt: null }).where(eq(ad.id, "345"));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  await db.delete(appSetting).where(inArray(appSetting.name, ["runware", "openrouter", "ai_text"]));
  await db.$client.end();
});

const question = (over: Partial<ChatQuestion> = {}): ChatQuestion => ({ id: randomUUID(), chatId: randomUUID(), question: "Która reklama jest najdroższa?", model: "anthropic:claude@opus-5.6", period: { days: 30 }, ...over });
const queued: string[] = [];
const queue = async (id: string) => void queued.push(id);
const send = (q: ChatQuestion, by = memberId, to = CAMPAIGN) => askCampaign(to, q, { id: by, locale: "pl" }, async () => true, queue);
async function asked(over: Partial<ChatQuestion> = {}, by = memberId) {
  const q = question(over);
  expect(await send(q, by)).toEqual({ ok: true });
  return q;
}
const USAGE = { input: 40, cacheWrite: 7000, cacheRead: 0, output: 1500 };
const COST = (40 * 4 + 7000 * 5 + 1500 * 20) / 1e6;
const said = (text: string, over: object = {}): MessageOutcome => ({ ok: true, value: { text, stop: "end_turn", usage: USAGE, cost: null, ...over } });

/** Claude as far as a test lets it write: `write` shows an answer, `end` finishes the call. */
function claude() {
  const gate = Promise.withResolvers<MessageOutcome>();
  const begun = Promise.withResolvers<(answer: string) => void>();
  const calls: { input: Parameters<typeof messages>[1]; signal?: AbortSignal }[] = [];
  const ask: typeof messages = (_key, input, { onText, signal } = {}) => {
    calls.push({ input, signal });
    // Like a cut connection after it began.
    signal?.addEventListener("abort", () => gate.resolve({ ok: false, error: { code: "runware_unavailable", retryable: true, usage: { input: 40, cacheWrite: 7000, cacheRead: 0 } } }));
    begun.resolve(onText ?? (() => {}));
    return gate.promise;
  };
  return { ask, calls, write: async (answer: string) => (await begun.promise)(answer), end: gate.resolve };
}
/** Asks and answers at once. */
async function answeredWith(outcome: MessageOutcome, over: Partial<ChatQuestion> = {}) {
  const q = await asked(over);
  const ai = claude();
  ai.end(outcome);
  await runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
  return { q, ai, turn: await turnOf(q) };
}
const view = async (chatId: string | null = null, of = CAMPAIGN) => {
  const found = await chatOf(of, chatId);
  if (!found) throw new Error("gone");
  return found;
};
const turnOf = async (q: ChatQuestion) => (await view(q.chatId)).turns.find((t) => t.id === q.id)!;
const spent = async (id: string) => (await db.select({ cost: generationCost.cost }).from(generationCost).where(eq(generationCost.taskUuid, id))).map((r) => Number(r.cost));
const sentText = (ai: ReturnType<typeof claude>) => ai.calls[0].input.messages.flatMap((m) => m.content.map((b) => (b.type === "text" ? b.text : `<${b.type}>`)));

describe("what the AI is shown", () => {
  it("has the figures of the analysis for the same period, level by level", async () => {
    const period = { since: addDays(today, -6), until: today };
    const { data, refs } = buildContext((await readSources(CAMPAIGN, period))!);
    const json = JSON.parse(data);
    const shown = new Map<string, Record<string, unknown>>([json.campaign, ...json.adSets, ...json.ads].map((o) => [refs.get(o.ref)!.id, o]));
    const account = { id: ACCOUNT, timeZone: "Europe/Warsaw" };
    let [compared, numbers] = [0, 0];
    const shownAs = (value: number, kind: (typeof FIGURES)[number][2]) => new Intl.NumberFormat("pl", kind === "money" ? { style: "currency", currency: "PLN" } : { maximumFractionDigits: 2, ...(kind === "percent" && { style: "percent" }) }).format(value);
    for (const level of ["campaign", "adset", "ad"] as const) {
      const { rows, basis } = await adAnalysis(account, { ...parseAnalysisFilters({ level, campaign: CAMPAIGN }, today, null), period }, DEFAULT_SCORE_RULES);
      expect(basis).toEqual({ kind: "target", cpl: 40 });
      for (const row of rows) {
        const o = shown.get(row.key)!;
        // Every figure the page has, rounded as the page rounds it; one it has none of is "unknown", or left out where there is nothing to divide by.
        for (const [name, key, kind] of FIGURES) {
          const [ours, page] = [json.unknownOfAll.includes(name) ? "unknown" : o[name], row[key]];
          const said = `${row.name} ${name}: ${ours} for ${page}`;
          if (typeof ours !== "number") expect(ours === undefined ? page === null : page === null || (page === 0 && ours === "unknown"), said).toBe(true);
          else expect(shownAs(kind === "percent" ? ours / 100 : ours, kind), said).toBe(shownAs(page!, kind));
          if (typeof ours === "number") numbers++;
        }
        expect(o.verdict).toBe({ scale: "scale", watch: "watch", stop: "stop", unknown: "not judged" }[row.verdict.lane]);
        compared++;
      }
    }
    expect(compared).toBe(9);
    expect(numbers).toBeGreaterThan(70);
    expect(shown.get("340")).toMatchObject({ leads: 2, qual: 1, won: 1, rev: 900, cpl: 60 });
    // One whose leads nobody could read is not one without leads.
    expect([shown.get("344")?.leads, shown.get("345")?.leads, shown.get("345")?.cpl]).toEqual([0, "unknown", "unknown"]);
    expect(data).not.toMatch(/Testowa|Wrzesińska|klient\.example|600100200|Chat Tester/);
  });

  it("goes with whole pictures of the four ads that spent most, as far as they can be sent", async () => {
    const GIF = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");
    // Called something else than it is: Claude would refuse the question.
    await db.insert(adMedia).values([{ adId: "340", position: 0, bytes: PNG, type: "image/jpeg", small: Buffer.from("small") }, { adId: "341", position: 0, bytes: GIF, type: "image/gif" }, { adId: "343", position: 0, bytes: PNG, type: "image/png" }, { adId: "344", position: 0, bytes: PNG, type: "image/png" }]);
    const { ai } = await answeredWith(said("Tak."));
    const [first] = ai.calls[0].input.messages;
    expect(first.content.flatMap((b) => (b.type === "image" ? [b.source] : []))).toEqual([{ type: "base64", media_type: "image/png", data: PNG.toString("base64") }, { type: "base64", media_type: "image/png", data: PNG.toString("base64") }]);
    const data = JSON.parse(sentText(ai).find((t) => t.startsWith("<campaign_data>"))!.replace(/<\/?campaign_data>/g, ""));
    expect(data.ads.map((a: { picture?: string }) => a.picture ?? "")).toEqual(["attached", "not usable", "none stored", "attached", "", "none stored"]);
    // Cut off in the middle: its first bytes are those of a picture, and Claude would refuse every question.
    await db.update(adMedia).set({ bytes: PNG.subarray(0, 50) }).where(eq(adMedia.adId, "340"));
    expect((await answeredWith(said("Tak."))).ai.calls[0].input.messages[0].content.filter((b) => b.type === "image")).toHaveLength(1);
  });

  it("is computed anew for each question, and earlier ones keep their own period and hour", async () => {
    const chatId = randomUUID();
    const { q } = await answeredWith(said("Najdroższa jest Reklama 5."), { chatId });
    await db.update(campaignChatTurn).set({ dataAt: new Date("2026-12-20T08:10:00Z") }).where(eq(campaignChatTurn.id, q.id));
    await db.update(adDay).set({ spend: "77" }).where(eq(adDay.adId, "340"));
    const since = addDays(today, -6);
    const { ai, turn } = await answeredWith(said("Teraz inaczej."), { chatId, question: "A w tym tygodniu?", period: { days: 7 } });
    const texts = sentText(ai);
    expect(texts[0]).toContain(`"period":{"since":"${since}","until":"${today}"}`);
    expect(texts[0]).toContain('"spend":77,');
    expect(texts.slice(1)).toEqual([
      `Question (period ${addDays(today, -29)} to ${today}, figures read 2026-12-20 09:00, button line ${markerOf(chatId)}):\nKtóra reklama jest najdroższa?`,
      "Najdroższa jest Reklama 5.",
      expect.stringMatching(new RegExp(`^Question \\(period ${since} to ${today}, figures read \\d{4}-\\d\\d-\\d\\d \\d\\d:00, button line ${markerOf(chatId)}\\):\nA w tym tygodniu\\?$`)),
    ]);
    expect(turn.period).toEqual({ since, until: today });
    expect(turn.dataAt).not.toBeNull();
  });
});

describe("a question", () => {
  it("is stored and paid once however often it is sent, and stays one at a time in a conversation", async () => {
    queued.length = 0;
    const q = question();
    expect(await Promise.all([send(q), send(q), send(q)])).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(queued).toEqual([q.id]);
    // Another question in the same conversation waits; one of another conversation does not.
    expect(await send(question({ chatId: q.chatId }))).toEqual({ ok: false, error: "chat_busy" });
    await expect(db.insert(campaignChatTurn).values({ id: randomUUID(), chatId: q.chatId, campaignId: CAMPAIGN, since: today, until: today, question: "?", hidden: false, locale: "pl", model: q.model, accessEnds: 0 })).rejects.toThrow();
    const chatId = randomUUID();
    const both = await Promise.all([send(question({ chatId })), send(question({ chatId }), await newMember())]);
    expect(both.map((r) => (r.ok ? "ok" : r.error)).sort()).toEqual(["chat_busy", "ok"]);

    const ai = claude();
    ai.end(said("Reklama 5."));
    expect((await Promise.all([runAnswer(q.id, { ask: ai.ask }), runAnswer(q.id, { ask: ai.ask })])).sort()).toEqual(["done", "skipped"]);
    expect(await send(q)).toEqual({ ok: true });
    expect(await runAnswer(q.id, { ask: ai.ask })).toBe("skipped");
    expect([ai.calls.length, queued.filter((id) => id === q.id).length, await spent(q.id)]).toEqual([1, 1, [COST]]);
    expect(await turnOf(q)).toMatchObject({ state: "done", answer: "Reklama 5.", costUsd: COST, costKnown: true, by: "Chat Tester", error: null });
  });

  it("of somebody else, of another campaign or of one the team does not have is not found", async () => {
    const q = await asked();
    expect(await send(q, await newMember())).toEqual({ ok: false, error: "not_found" });
    expect(await send(q, memberId, "33012")).toEqual({ ok: false, error: "not_found" });
    expect(await send({ ...q, chatId: randomUUID() })).toEqual({ ok: false, error: "not_found" });
    expect(await send(question({ chatId: q.chatId }), memberId, "33012")).toEqual({ ok: false, error: "not_found" });
    for (const to of ["999", "x", "1 or 1=1"]) expect(await send(question(), memberId, to)).toEqual({ ok: false, error: "not_found" });
    expect(await chatOf("999", null)).toBeNull();
    // A conversation is seen in its own campaign only.
    expect((await view(q.chatId, "33012")).turns).toEqual([]);
  });

  it("needs a key, a member still signed in and days the analysis can show", async () => {
    expect(await askCampaign(CAMPAIGN, question(), { id: memberId, locale: "pl" }, async () => false, queue)).toEqual({ ok: false, error: "unauthorized" });
    for (const period of [{ since: today, until: addDays(today, -1) }, { since: today, until: addDays(today, 1) }, { since: "2001-01-01", until: today }]) expect(await send(question({ period }))).toEqual({ ok: false, error: "invalid" });
    await db.delete(appSetting).where(eq(appSetting.name, "runware"));
    expect(await send(question())).toEqual({ ok: false, error: "ai_not_configured" });
    expect((await view()).ready).toBe(false);
    expect(await db.$count(campaignChatTurn, eq(campaignChatTurn.createdById, memberId))).toBe(0);
  });

  it("loses clients' data before it is stored or sent", async () => {
    const { q, ai, turn } = await answeredWith(said("Nie wiem."), { question: "Czy Grażynie Wrzesińskiej, 600 100 200, grazyna@klient.example podobała się reklama?" });
    const clean = "Czy [usunięto: imię lub nazwisko], [usunięto: telefon], [usunięto: e-mail] podobała się reklama?";
    expect(turn).toMatchObject({ question: clean, hidden: true });
    expect(sentText(ai).at(-1)).toContain(clean);
    const [row] = await db.select().from(campaignChatTurn).where(eq(campaignChatTurn.id, q.id));
    expect(JSON.stringify([row, ai.calls[0].input])).not.toMatch(/Wrzesińsk|600 ?100|klient\.example/);
    // A token would outlive the question.
    expect((await db.execute(sql`select 1 from pii_token`)).rows).toEqual([]);
    // Meta's test lead must not hide the word "lead".
    await db.update(lead).set({ fullName: "<test lead: dummy data for full_name>" }).where(eq(lead.metaLeadId, "330"));
    expect(await turnOf(await asked({ question: "Czy leady i dane są dobre?" }))).toMatchObject({ question: "Czy leady i dane są dobre?", hidden: false });
  });

  it("hides the leads of the whole ad account, also one known only by an ad", async () => {
    const at = { source: "native" as const, createdTime: new Date() };
    await db.insert(lead).values([
      { ...at, metaLeadId: "3390", fullName: "Zenobia Latowska", campaignId: "33012", adAccountId: ACCOUNT },
      { ...at, metaLeadId: "3391", fullName: "Bonifacy Reklamski", adId: "340" },
      { ...at, metaLeadId: "3392", fullName: "Eustachy Obcowski", campaignId: "33021", adAccountId: "3302" },
    ]);
    expect((await turnOf(await asked({ question: "Zenobia Latowska, Bonifacy Reklamski, Eustachy Obcowski?" }))).question).toBe("[usunięto: imię lub nazwisko], [usunięto: imię lub nazwisko], Eustachy Obcowski?");
  });

  it("asked about somebody before they were a lead goes without them once they are, and they leave every conversation when erased", async () => {
    const chatId = randomUUID();
    const first = await answeredWith(said("Zofia Wiśniewska mogła ją widzieć. Numer firmy z reklamy to 700 800 900."), { chatId, question: "Czy Zofia Wiśniewska widziała reklamę?" });
    expect(first.turn).toMatchObject({ question: "Czy Zofia Wiśniewska widziała reklamę?", hidden: false });
    const [other] = [await answeredWith(said("Zadzwoń pod 700 800 900, ul. Lipowa 7."), { question: "Jaki numer jest w reklamie?" })];
    await db.insert(lead).values({ metaLeadId: "3393", source: "native", createdTime: new Date(), fullName: "Zofia Wiśniewska", phone: "+48511222333", adAccountId: ACCOUNT, campaignId: CAMPAIGN });
    // Waiting while she came in: the worker looks as well.
    const { ai } = await answeredWith(said("Nie wiem. Napisz do Zofii Wiśniewskiej."), { chatId, question: "A Wiśniewskiej się podobała?" });
    expect(sentText(ai).slice(1)).toEqual([
      expect.stringMatching(/:\nCzy \[usunięto: imię lub nazwisko\] widziała reklamę\?$/),
      "[usunięto: imię lub nazwisko] mogła ją widzieć. Numer firmy z reklamy to [usunięto: telefon].",
      expect.stringMatching(/:\nA \[usunięto: imię lub nazwisko\] się podobała\?$/),
    ]);
    const [{ id }] = await db.select({ id: lead.id }).from(lead).where(eq(lead.metaLeadId, "3393"));
    expect(await eraseLead(id, memberId)).toEqual({ ok: true });
    const { turns, conversations } = await view(chatId);
    expect(JSON.stringify([turns, conversations])).not.toMatch(/Wiśniewsk|Zofi/);
    expect(turns.map((t) => [t.question, t.answer, t.hidden])).toEqual([
      ["Czy [usunięto: imię lub nazwisko] widziała reklamę?", "[usunięto: imię lub nazwisko] mogła ją widzieć. Numer firmy z reklamy to 700 800 900.", false],
      ["A [usunięto: imię lub nazwisko] się podobała?", "Nie wiem. Napisz do [usunięto: imię lub nazwisko].", true],
    ]);
    // What is not hers stays.
    expect((await turnOf(other.q)).answer).toBe("Zadzwoń pod 700 800 900, ul. Lipowa 7.");
  });

  describe("a person erased while an answer is written", () => {
    // Of another account: nobody here recognises her.
    const stranger = async (over: object = {}) => (await db.insert(lead).values({ metaLeadId: "3396", source: "native", createdTime: new Date(), fullName: "Bożena Kwiecińska", adAccountId: "3302", ...over }).returning({ id: lead.id }))[0].id;
    const NAMED = /Bożen|Kwieci/;
    const rows = async () => JSON.stringify(await db.select().from(campaignChatTurn));

    it.each([["the question names", "Czy Bożena Kwiecińska widziała reklamę?", "Bożena Kwiecińska mogła"], ["only the worker holds", "Kto jest w reklamie?", "W reklamie jest"]])("does not come back when %s her", async (_what, asks, saved) => {
      const id = await stranger();
      const q = await asked({ question: asks });
      const ai = claude();
      const working = runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
      await ai.write(saved);
      await vi.waitFor(async () => expect((await turnOf(q)).answer).toBe(saved));
      expect(await eraseLead(id, memberId)).toEqual({ ok: true });
      const whole = "W reklamie jest Bożena Kwiecińska.";
      await ai.write(whole);
      ai.end(said(whole));
      expect(await working).toBe("cancelled");
      expect(await rows()).not.toMatch(NAMED);
      const next = await answeredWith(said("Tak."), { chatId: q.chatId });
      expect(JSON.stringify(next.ai.calls[0].input.messages)).not.toMatch(NAMED);
    });

    it("does not stay in an answer that began while the conversations were searched", async () => {
      const id = await stranger();
      const { q: old } = await answeredWith(said("Tak."), { question: "Czy Bożena Kwiecińska widziała reklamę?" });
      const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const holding = db.transaction(async (tx) => {
        await tx.select().from(campaignChatTurn).where(eq(campaignChatTurn.id, old.id)).for("update");
        held.resolve();
        await release.promise;
      });
      await held.promise;
      const erasing = eraseLead(id, memberId);
      await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows).toHaveLength(1), { timeout: 5_000 });
      const q = await asked();
      const ai = claude();
      const working = runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
      await ai.write("Bożena Kwiecińska");
      await vi.waitFor(async () => expect((await turnOf(q)).answer).toBe("Bożena Kwiecińska"));
      release.resolve();
      await holding;
      expect(await erasing).toEqual({ ok: true });
      ai.end(said("Bożena Kwiecińska."));
      expect(await working).toBe("cancelled");
      expect(await rows()).not.toMatch(NAMED);
    });

    it.each(["<test lead: dummy data for full_name>", "Test Test", "Testowy Lead 2"])("takes no ordinary word with it when it was %s", async (fullName) => {
      const id = await stranger({ fullName, email: "proba@klient.example" });
      const words = "Is a test worth it? Full name, data and cost per lead. Testowy lead.";
      const { q } = await answeredWith(said(`${words} proba@klient.example`), { question: words });
      expect(await eraseLead(id, memberId)).toEqual({ ok: true });
      expect(await turnOf(q)).toMatchObject({ question: words, answer: `${words} [usunięto: e-mail]` });
    });
  });

  it("an erasure under way holds up only that lead and the questions that name them", async () => {
    const naming = await answeredWith(said("Nie wiem."), { question: "Czy Zofia Wiśniewska widziała reklamę?" });
    const other = await answeredWith(said("Reklama 0."));
    const [{ id }] = await db.insert(lead).values({ metaLeadId: "3394", source: "native", createdTime: new Date(), fullName: "Zofia Wiśniewska", adAccountId: ACCOUNT, campaignId: CAMPAIGN }).returning({ id: lead.id });
    const [recording] = await db.insert(leadRecording).values({ leadId: id, fileName: "a.ogg", mime: "audio/ogg", sizeBytes: 1 }).returning({ id: leadRecording.id });
    const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    // The erasure deletes recordings after it went through the conversations: there it waits for us.
    const holding = db.transaction(async (tx) => {
      await tx.select().from(leadRecording).where(eq(leadRecording.id, recording.id)).for("update");
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const erasing = eraseLead(id, memberId);
    try {
      await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%lead_recording%'`)).rows).toHaveLength(1), { timeout: 5_000 });
      const now = (work: (tx: Tx) => Promise<unknown>) =>
        db.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '300ms'`);
          await work(tx);
        }).then(() => "went on", (error) => (error as { cause?: { code?: string } }).cause?.code);
      const goesOn = {
        "reading all leads, hers too": now((tx) => tx.select().from(lead)),
        "another lead": now((tx) => tx.update(lead).set({ stage: "contacted" }).where(eq(lead.metaLeadId, "330"))),
        "a new lead": now((tx) => tx.insert(lead).values({ metaLeadId: "3395", source: "native", createdTime: new Date(), adAccountId: ACCOUNT, campaignId: CAMPAIGN })),
        "a sync": now((tx) => tx.update(adAccount).set({ lastSyncedAt: new Date() }).then(() => tx.update(campaign).set({ status: "paused" })).then(() => tx.update(adDay).set({ spend: "1" }))),
        "another answer": now((tx) => tx.update(campaignChatTurn).set({ answer: "Dalej" }).where(eq(campaignChatTurn.id, other.q.id))),
        "a new question": send(question()).then((r) => (r.ok ? "went on" : r.error)),
        "her lead": now((tx) => tx.update(lead).set({ stage: "contacted" }).where(eq(lead.id, id))),
        "the question that names her": now((tx) => tx.update(campaignChatTurn).set({ answer: "Dalej" }).where(eq(campaignChatTurn.id, naming.q.id))),
      };
      const LOCKED = "55P03";
      expect(Object.fromEntries(await Promise.all(Object.entries(goesOn).map(async ([what, done]) => [what, await done])))).toEqual({
        "reading all leads, hers too": "went on", "another lead": "went on", "a new lead": "went on", "a sync": "went on", "another answer": "went on", "a new question": "went on", "her lead": LOCKED, "the question that names her": LOCKED,
      });
    } finally {
      release.resolve();
      await holding;
    }
    expect(await erasing).toEqual({ ok: true });
    expect((await turnOf(naming.q)).question).toBe("Czy [usunięto: imię lub nazwisko] widziała reklamę?");
  });

  it("an erasure lets the web answer others while it goes through the conversations", async () => {
    await db.execute(sql`insert into campaign_chat_turn (id, chat_id, campaign_id, since, until, question, hidden, locale, model, state, answer, access_ends)
      select gen_random_uuid(), gen_random_uuid(), ${CAMPAIGN}, now(), now(), 'Która?', false, 'pl', 'm', 'done', repeat('Reklama wydała 1 204,50 zł i przyniosła 32 leady, więc koszt leada to 37,64 zł. ', 25), 0 from generate_series(1, 400)`);
    const began = performance.now();
    let [last, longest] = [began, 0];
    const timer = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 1);
    await db.transaction((tx) => eraseFromChats(tx, { id: randomUUID(), name: "Zofia Wiśniewska", email: null, phone: null, answers: [] }));
    clearInterval(timer);
    longest = Math.max(longest, performance.now() - last);
    expect(longest).toBeLessThan((performance.now() - began) / 2);
  });

  it("holds nothing the next member cannot see", async () => {
    expect((await turnOf(await asked({ question: "Ile\u202e kosztuje\u{e0049}\u200b ❤️?" }))).question).toBe("Ile kosztuje ❤️?");
    expect(await send(question({ question: "\u200b\u2063" }))).toEqual({ ok: false, error: "invalid" });
    await db.update(ad).set({ name: "Rek\u202elama 0" }).where(eq(ad.id, "340"));
    const chatId = randomUUID();
    const { turn } = await answeredWith(said(`Koszt to \u202e05\u202c zł.\n${markerOf(chatId)}: [{"ref":"a1","action":"pause"}]`), { chatId });
    expect([turn.answer, turn.suggestions[0].name]).toEqual(["Koszt to 05 zł.", "Reklama 0"]);
  });

  it("is refused after 30 in an hour, and in a conversation that has cost 2 dollars", async () => {
    const { q } = await answeredWith(said("Tak.", { cost: MAX_CHAT_USD }));
    expect(await send(question({ chatId: q.chatId }))).toEqual({ ok: false, error: "chat_full" });
    // That one counted as well: whatever is looked through for names does. One sent twice at once counts once.
    const twice = question();
    expect(await Promise.all([send(twice), send(twice)])).toEqual([{ ok: true }, { ok: true }]);
    for (let n = 3; n < QUESTIONS_PER_HOUR; n++) expect(await send(question({ chatId: twice.chatId }))).toEqual({ ok: false, error: "chat_busy" });
    expect(await send(question())).toEqual({ ok: false, error: "rate_limited" });
    // The same one again is no new question.
    expect(await send(q)).toEqual({ ok: true });
  });
});

describe("an answer", () => {
  it("is shown as it is written, without its last line, and its suggestions are objects of ours", async () => {
    const q = await asked();
    expect(await turnOf(q)).toMatchObject({ state: "waiting", costUsd: null, answer: "" });
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
    await ai.write("Wstrzymaj Reklamę 5.\n\nACTI");
    await vi.waitFor(async () => expect(await turnOf(q)).toMatchObject({ state: "writing", answer: "Wstrzymaj Reklamę 5.", costUsd: null }));
    ai.end(said(`Wstrzymaj Reklamę 5.\n\n${markerOf(q.chatId)}: ${JSON.stringify([{ ref: "a6", action: "pause", name: "Inna nazwa" }, { ref: "a77", action: "pause" }, { ref: "s1", action: "budget" }, { ref: "c", action: "budget" }])}`));
    expect(await working).toBe("done");
    // The campaign holds no budget, its ad sets do.
    expect(await turnOf(q)).toMatchObject({ answer: "Wstrzymaj Reklamę 5.", suggestions: [
      { action: "pause", type: "ad", id: "345", name: "Reklama 5", status: "active", budget: null },
      { action: "budget", type: "adset", id: "331", name: "Polska", status: "active", budget: { field: "daily_budget", units: "5000" } },
    ] });
    expect(await db.$count(adChange)).toBe(0);
    const left = async () => (await turnOf(q)).suggestions.map((s) => s.id);
    // What no longer runs is not offered for a pause, nor what stands under something switched off.
    await db.update(adset).set({ ownStatus: "paused" }).where(eq(adset.id, "332"));
    expect(await left()).toEqual(["331"]);
    await db.update(adset).set({ dailyBudget: null }).where(eq(adset.id, "331"));
    expect(await left()).toEqual([]);
    await db.update(adset).set({ ownStatus: "active", dailyBudget: "50.00" }).where(eq(adset.campaignId, CAMPAIGN));
    expect(await left()).toEqual(["345", "331"]);
    await db.update(metaConnection).set({ canWrite: false });
    expect(await view(q.chatId)).toMatchObject({ canChange: false, turns: [{ suggestions: [] }] });
  });

  it("cut at its length limit says so, without suggestions; without any text it failed, and both are paid", async () => {
    const chatId = randomUUID();
    const line = `${markerOf(chatId)}: [{"ref":"a1","action":"pause"}]`;
    const cut = await answeredWith(said(`Wstrzymaj ją.\n${line}`, { stop: "max_tokens" }), { chatId });
    expect(cut.turn).toMatchObject({ state: "done", error: "answer_cut", answer: "Wstrzymaj ją.", suggestions: [], costUsd: COST });
    for (const [text, stop, error] of [["", "max_tokens", "ai_invalid"], [line, "end_turn", "ai_invalid"], ["", "refusal", "runware_content_refused"]]) {
      expect((await answeredWith(said(text, { stop }), { chatId })).turn).toMatchObject({ state: "failed", error, answer: "", suggestions: [], costUsd: COST, costKnown: true });
    }
  });

  it("asks the AI only within the month's budget, also side by side", async () => {
    await setRunwareBudget(0.35, memberId);
    const [one, two] = [await asked(), await asked()];
    const ai = claude();
    const working = [one, two].map((q) => runAnswer(q.id, { ask: ai.ask, saveMs: 5 }));
    await ai.write("Tak");
    await vi.waitFor(async () => expect((await Promise.all([one, two].map(turnOf))).some((t) => t.state === "failed")).toBe(true));
    ai.end(said("Tak."));
    expect((await Promise.all(working)).sort()).toEqual(["done", "failed"]);
    expect(ai.calls).toHaveLength(1);
    const refused = (await Promise.all([one, two].map(turnOf))).find((t) => t.state === "failed");
    expect(refused).toMatchObject({ error: "budget_reached", costUsd: 0, costKnown: true });
  });

  it("waits with its reservation for one that is being made, so two never share the last of the budget", async () => {
    const reserve = (tx: Tx) => reserveCost(tx, { name: "runware", budgetUsd: 0.5 }, { kind: "chat", memberId, taskUuid: randomUUID() }, 0.3);
    const [made, commit] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const first = db.transaction(async (tx) => {
      const id = await reserve(tx);
      made.resolve();
      await commit.promise;
      return id;
    });
    await made.promise;
    const second = db.transaction(reserve);
    await new Promise((resolve) => setTimeout(resolve, 200));
    commit.resolve();
    expect([typeof (await first), await second]).toEqual(["string", null]);
  });

  it("is not begun once its member's access was ended, also when they are back", async () => {
    const q = await asked();
    const colleague = await newMember();
    expect(await deactivateMember(colleague, memberId)).toEqual({ ok: true });
    expect(await reactivateMember(colleague, memberId)).toMatchObject({ ok: true });
    const ai = claude();
    expect(await runAnswer(q.id, { ask: ai.ask })).toBe("failed");
    expect([ai.calls.length, await spent(q.id)]).toEqual([0, []]);
    expect(await turnOf(q)).toMatchObject({ error: "access_ended", costUsd: 0, costKnown: true });
  });
});

describe("what a question that went wrong costs", () => {
  const failed = (error: object): MessageOutcome => ({ ok: false, error: { code: "runware_unavailable", retryable: true, ...error } });
  /** The input as it was told, and the longest answer. */
  const MOST = (40 * 4 + 7000 * 5 + 8000 * 20) / 1e6;

  it("nothing when it was surely refused before any work", async () => {
    expect((await answeredWith(failed({ code: "rate_limited", free: true }))).turn).toMatchObject({ state: "failed", error: "rate_limited", costUsd: 0, costKnown: true });
  });

  it("all that was reserved when nobody knows, and never less than what surely went in", async () => {
    const lost = (await answeredWith(failed({}))).turn;
    expect(lost).toMatchObject({ state: "failed", error: "runware_unavailable", costKnown: false });
    expect(lost.costUsd).toBeGreaterThan(0.16);
    const cut = (await answeredWith(failed({ usage: { input: 40, cacheWrite: 7000, cacheRead: 0 } }))).turn;
    expect(cut).toMatchObject({ costUsd: MOST, costKnown: false });
    // An answer without a word of what it used.
    const silent = (await answeredWith(said("Tak.", { usage: null }))).turn;
    expect(silent).toMatchObject({ state: "done", costKnown: false });
    expect(silent.costUsd).toBeGreaterThan(0.16);
    // Runware's own word comes before ours.
    expect((await answeredWith(failed({ cost: 0.03 }))).turn).toMatchObject({ costUsd: 0.03, costKnown: true });
  });

  it("the most it can have been when it was stopped; nothing when nobody had begun", async () => {
    const q = await asked();
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
    await ai.write("Pierwsze zdanie.");
    await vi.waitFor(async () => expect((await turnOf(q)).answer).toBe("Pierwsze zdanie."));
    expect(await stopAnswer(q.id)).toEqual({ ok: true });
    await ai.write("Pierwsze zdanie. Drugie");
    expect(await working).toBe("cancelled");
    expect(ai.calls[0].signal?.aborted).toBe(true);
    expect(await turnOf(q)).toMatchObject({ state: "cancelled", answer: "Pierwsze zdanie.", error: null, costUsd: MOST, costKnown: false });
    const waiting = await asked();
    await stopAnswer(waiting.id);
    expect(await turnOf(waiting)).toMatchObject({ state: "cancelled", costUsd: 0, costKnown: true });
    expect(await runAnswer(waiting.id, { ask: ai.ask })).toBe("skipped");
  });

  it.each([["stopped", (q: ChatQuestion) => stopAnswer(q.id)], ["removed with its conversation", (q: ChatQuestion) => removeChat(q.chatId)]] as const)("nothing when it was %s while the data were read: the AI is never asked", async (what, end) => {
    const q = await asked();
    const [held, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    // The worker has taken the question and waits here for the figures.
    const holding = db.transaction(async (tx) => {
      await tx.execute(sql`lock table ad_day in access exclusive mode`);
      held.resolve();
      await release.promise;
    });
    await held.promise;
    const ai = claude();
    ai.end(said("Tak."));
    const working = runAnswer(q.id, { ask: ai.ask });
    await vi.waitFor(async () => expect((await db.select({ state: campaignChatTurn.state }).from(campaignChatTurn).where(eq(campaignChatTurn.id, q.id)))[0].state).toBe("writing"));
    await end(q);
    release.resolve();
    await holding;
    expect(await working).toBe("cancelled");
    expect([ai.calls.length, await spent(q.id)]).toEqual([0, []]);
    expect((await view(q.chatId)).turns.map((t) => [t.state, t.costUsd, t.costKnown, t.error])).toEqual(what === "stopped" ? [["cancelled", 0, true, null]] : []);
  });

  it("the most it can have been when it was stopped while the AI only thought, which is noticed within a second or so", async () => {
    const q = await asked();
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask });
    await vi.waitFor(() => expect(ai.calls).toHaveLength(1), { timeout: 5_000 });
    const began = performance.now();
    await stopAnswer(q.id);
    expect(await working).toBe("cancelled");
    expect(performance.now() - began).toBeLessThan(3_000);
    expect(ai.calls[0].signal?.aborted).toBe(true);
    expect(await turnOf(q)).toMatchObject({ state: "cancelled", answer: "", costUsd: MOST, costKnown: false });
  });

  it("its reservation when the worker died, and it is never asked again by itself", async () => {
    const q = await asked();
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask, saveMs: 60_000 });
    await ai.write("Połowa");
    await db.update(campaignChatTurn).set({ beatAt: new Date(Date.now() - 31_000) }).where(eq(campaignChatTurn.id, q.id));
    const dead = await turnOf(q);
    expect(dead).toMatchObject({ state: "failed", error: "chat_lost", costKnown: false });
    expect(dead.costUsd).toBeGreaterThan(0.16);
    expect(await waitingQuestions()).toEqual([]);
    expect(await runAnswer(q.id, { ask: ai.ask })).toBe("skipped");
    // Late after all: the ledger learns what it was, the answer stays lost.
    ai.end(said("Cała odpowiedź."));
    expect(await working).toBe("failed");
    expect(await turnOf(q)).toMatchObject({ state: "failed", error: "chat_lost", costUsd: COST, costKnown: true });
    // One no worker ever began, and one whose job may only be lost.
    const [never, late] = [await asked(), await asked()];
    await db.update(campaignChatTurn).set({ createdAt: new Date(Date.now() - 6 * 60_000) }).where(eq(campaignChatTurn.id, never.id));
    await db.update(campaignChatTurn).set({ createdAt: new Date(Date.now() - 20_000) }).where(eq(campaignChatTurn.id, late.id));
    expect(await waitingQuestions()).toEqual([late.id]);
    expect(await turnOf(never)).toMatchObject({ error: "chat_lost", costUsd: 0, costKnown: true });
  });

  it("the same when the worker stopped or broke while it answered", async () => {
    const stop = new AbortController();
    const q = await asked();
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask, stop: stop.signal, saveMs: 5 });
    await ai.write("Połowa");
    stop.abort();
    expect(await working).toBe("failed");
    expect(await turnOf(q)).toMatchObject({ error: "chat_lost", answer: "Połowa", costUsd: MOST, costKnown: false });
    const broken = await asked();
    await expect(runAnswer(broken.id, { ask: async () => Promise.reject(new Error("bug")) })).rejects.toThrow("bug");
    const turn = await turnOf(broken);
    expect(turn).toMatchObject({ state: "failed", error: "chat_lost", costKnown: false });
    expect(turn.costUsd).toBeGreaterThan(0.16);
  });
});

describe("conversations", () => {
  it("are listed newest first with who began them, how many questions and what they cost; any member goes on", async () => {
    const chatId = randomUUID();
    await answeredWith(said("Jeden."), { chatId, question: "Pierwsze pytanie" });
    const other = await answeredWith(said("Inna."), { question: "Druga rozmowa" });
    const colleague = await newMember();
    await db.execute(sql`update "user" set name = 'Kolega' where id = ${colleague}`);
    const more = question({ chatId, question: "Dalej" });
    expect(await send(more, colleague)).toEqual({ ok: true });
    const { conversations } = await view();
    expect(conversations.map(({ id, title, by, turns, costUsd }) => ({ id, title, by, turns, costUsd }))).toEqual([
      { id: chatId, title: "Pierwsze pytanie", by: "Chat Tester", turns: 2, costUsd: COST },
      { id: other.q.chatId, title: "Druga rozmowa", by: "Chat Tester", turns: 1, costUsd: COST },
    ]);
    expect((await view(chatId)).turns.map((t) => [t.question, t.by])).toEqual([["Pierwsze pytanie", "Chat Tester"], ["Dalej", "Kolega"]]);
  });

  it("removed while an answer is written let the provider go, and what they cost stays", async () => {
    const q = await asked();
    const ai = claude();
    const working = runAnswer(q.id, { ask: ai.ask, saveMs: 5 });
    await ai.write("Zaczynam");
    expect(await removeChat(q.chatId)).toEqual({ ok: true });
    await ai.write("Zaczynam pisać");
    expect(await working).toBe("cancelled");
    expect(ai.calls[0].signal?.aborted).toBe(true);
    expect(await spent(q.id)).toEqual([0.19516]);
    expect((await view(q.chatId)).turns).toEqual([]);
    // A request that was late does not bring it back.
    expect(await send(q)).toEqual({ ok: false, error: "not_found" });
  });

  it("go with their campaign and its account, and 12 months after their last question", async () => {
    const [old, going, elsewhere] = [randomUUID(), randomUUID(), randomUUID()];
    const now = new Date();
    const row = (chatId: string, days: number, campaignId = CAMPAIGN) => ({ id: randomUUID(), chatId, campaignId, since: today, until: today, question: "?", hidden: false, locale: "pl" as const, model: "anthropic:claude@opus-5.6" as const, state: "done" as const, answer: "!", accessEnds: 0, createdAt: new Date(now.getTime() - days * 86_400_000), finishedAt: now });
    await db.insert(campaignChatTurn).values([row(old, 400), row(old, 366), row(going, 400), row(going, 364), row(elsewhere, 1, "33012")]);
    await pruneOld(now);
    const left = async () => (await db.select({ chatId: campaignChatTurn.chatId }).from(campaignChatTurn)).map((t) => t.chatId).sort();
    expect(await left()).toEqual([going, going, elsewhere].sort());
    await db.delete(campaign).where(eq(campaign.id, "33012"));
    expect(await left()).toEqual([going, going]);
    await db.delete(adAccount).where(eq(adAccount.id, ACCOUNT));
    expect(await left()).toEqual([]);
  });
});
