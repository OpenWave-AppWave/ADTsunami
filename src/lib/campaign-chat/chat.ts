import { and, asc, count, desc, eq, inArray, isNull, lt, max, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adset, campaign, campaignChatTurn, generationCost, user } from "@/db/schema";
import { parseAnalysisFilters } from "@/lib/ad-analysis";
import { heldBudget } from "@/lib/ad-change-text";
import { accessFor } from "@/lib/ad-changes";
import { runwareSetting } from "@/lib/ad-generator/service";
import { aiTextStatus, reserveCost, settleCost } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { queueChat } from "@/lib/jobs";
import type { Locale } from "@/lib/locale";
import { allow, giveBack } from "@/lib/rate-limit";
import { localTime } from "@/lib/report-period";
import { messages, type MessageOutcome } from "@/lib/runware";
import { toStorable } from "@/lib/storable";
import { accessEnds, type Allowed, type Result, stillStands, type Tx } from "@/lib/team";
import { markerOf, shownAnswer, suggestedIn, visible } from "./answer";
import { buildContext, hourOf, readSources } from "./context";
import { peopleOf, withoutPeople } from "./hide";
import { ceilingOf, costOf, MAX_ANSWER_TOKENS } from "./price";
import { conversation, HISTORY, systemPrompt } from "./prompt";
import { ANSWER_CUT, CHAT_DAYS, CHAT_MODELS, type ChatAction, type ChatView, MAX_QUESTION, type Suggestion } from "./view";

// Feature 033: a chat about one campaign. A question is a row of `campaign_chat_turn`, answered by the worker, as the runs of
// `ad-generator/writing.ts`: leaving the page stops nothing, and the page asks for `chatOf` every second meanwhile. Nothing
// here changes an ad account: a suggestion is a button that opens the dialog of feature 014. Questions and answers are never logged.

const HOUR = 3_600_000;
export const QUESTIONS_PER_HOUR = 30;
/** A conversation that has cost this much takes no more questions. */
export const MAX_CHAT_USD = 2;
const SAVE_MS = 400;
/** How often the worker says that it lives, and looks whether the question is still wanted. */
const BEAT_MS = 1_000;
/** Without a sign of life for this long, the worker that answered is gone. */
const DEAD_MS = 30_000;
/** Never begun: the worker is not running, or has too much to do. */
const LOST_MS = 5 * 60_000;
const CONVERSATIONS = 100;

const notFound = { ok: false, error: "not_found" } as const;
const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;
const isActive = inArray(campaignChatTurn.state, ["waiting", "writing"]);
const ago = (ms: number) => new Date(Date.now() - ms);
/** What a question cost is the row of the ledger with its id. */
const paidFor = eq(generationCost.taskUuid, sql`${campaignChatTurn.id}::text`);

/** The campaign of one of the team's ad accounts; null otherwise. */
async function teamCampaign(id: string) {
  if (!/^\d{1,32}$/.test(id)) return null;
  const [row] = await db
    .select({ id: campaign.id, name: campaign.name, status: campaign.status, dailyBudget: campaign.dailyBudget, lifetimeBudget: campaign.lifetimeBudget, accountId: adAccount.id, currency: adAccount.currency, timeZone: adAccount.timeZone })
    .from(campaign)
    .innerJoin(adAccount, eq(adAccount.id, campaign.adAccountId))
    .where(eq(campaign.id, id));
  return row ?? null;
}

// ---- Asking and stopping

export const chatQuestion = z.strictObject({
  id: z.uuid().toLowerCase(),
  chatId: z.uuid().toLowerCase(),
  question: z.string().trim().min(1).max(MAX_QUESTION),
  model: z.enum(CHAT_MODELS),
  period: z.union([z.strictObject({ days: z.literal(CHAT_DAYS) }), z.strictObject({ since: z.iso.date(), until: z.iso.date() })]),
});
export type ChatQuestion = z.infer<typeof chatQuestion>;

/** What is there already under a question's id: the member's own question once more, or something that is none of their business. */
async function askedBefore(on: Tx | typeof db, campaignId: string, { id, chatId }: ChatQuestion, memberId: string): Promise<Result | null> {
  const [turn] = await on.select({ campaignId: campaignChatTurn.campaignId, chatId: campaignChatTurn.chatId, by: campaignChatTurn.createdById }).from(campaignChatTurn).where(eq(campaignChatTurn.id, id));
  if (turn) return turn.by === memberId && turn.campaignId === campaignId && turn.chatId === chatId ? { ok: true } : notFound;
  // Paid for, and gone with its conversation: a request that was late does not bring it back.
  return (await on.$count(generationCost, eq(generationCost.taskUuid, id))) ? notFound : null;
}

/**
 * Asks the worker a question about a campaign, once per `id` however often it is sent, one at a time in a conversation.
 * Any member may go on with a conversation. Clients' data is taken out before anything is stored.
 */
export async function askCampaign(campaignId: string, asked: ChatQuestion, by: { id: string; locale: Locale }, allowed: Allowed, queue: (id: string) => Promise<unknown> = queueChat): Promise<Result> {
  const found = await teamCampaign(campaignId);
  if (!found) return notFound;
  if (!visible(asked.question).trim()) return { ok: false, error: "invalid" };
  const before = await askedBefore(db, campaignId, asked, by.id);
  if (before) return before;
  if (!(await aiTextStatus()).available.includes("runware")) return { ok: false, error: "ai_not_configured" };
  const { period, rangeInvalid } = parseAnalysisFilters("days" in asked.period ? { period: `${asked.period.days}d` } : { period: "custom", ...asked.period }, localTime(new Date(), found.timeZone).date, null);
  if (rangeInvalid) return { ok: false, error: "invalid" };
  // Before the search for names, which keeps the web's only thread busy: every question counts, also one refused below.
  const limit = `campaign-chat:${by.id}`;
  if (!allow(limit, QUESTIONS_PER_HOUR, HOUR)) return { ok: false, error: "rate_limited" };
  await endDead(campaignId);
  const { texts: [question], hidden } = await withoutPeople([toStorable(asked.question, MAX_QUESTION).trim()], await peopleOf(found.accountId), by.locale);
  const started = await db.transaction(async (tx): Promise<Result<{ fresh: boolean }>> => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" };
    // Two presses, two tabs or two members at once: one after the other, so the second finds the first.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`campaign_chat:${asked.chatId}`}))`);
    const again = await askedBefore(tx, campaignId, asked, by.id);
    if (again) return again.ok ? { ok: true, fresh: false } : again;
    const turns = await tx.select({ campaignId: campaignChatTurn.campaignId, state: campaignChatTurn.state, cost: generationCost.cost }).from(campaignChatTurn).leftJoin(generationCost, paidFor).where(eq(campaignChatTurn.chatId, asked.chatId));
    if (turns.some((t) => t.campaignId !== campaignId)) return notFound;
    if (turns.some((t) => t.state === "waiting" || t.state === "writing")) return { ok: false, error: "chat_busy" };
    if (turns.reduce((sum, t) => sum + Number(t.cost ?? 0), 0) >= MAX_CHAT_USD) return { ok: false, error: "chat_full" };
    await tx.insert(campaignChatTurn).values({ id: asked.id, chatId: asked.chatId, campaignId, ...period, question, hidden, locale: by.locale, model: asked.model, createdById: by.id, accessEnds: await accessEnds(tx, by.id) });
    return { ok: true, fresh: true };
  });
  if (!started.ok) return started;
  // A lost job is sent again by the worker's round every minute.
  if (started.fresh) await queue(asked.id);
  else giveBack(limit);
  return { ok: true };
}

/** "Przerwij": what is written stays. One nobody has begun is over at once; the worker ends the others when it notices, and settles what they cost. */
export async function stopAnswer(turnId: string): Promise<Result> {
  if (!isId(turnId)) return notFound;
  await db
    .update(campaignChatTurn)
    .set({ state: "cancelled", finishedAt: sql`case when ${campaignChatTurn.state} = 'waiting' then now() at time zone 'UTC' end` })
    .where(and(eq(campaignChatTurn.id, turnId), isActive));
  return { ok: true };
}

/** Removes a conversation for the whole team. An answer being written stops; what it cost stays in the ledger. */
export async function removeChat(chatId: string): Promise<Result> {
  if (!isId(chatId)) return notFound;
  await db.delete(campaignChatTurn).where(eq(campaignChatTurn.chatId, chatId));
  return { ok: true };
}

/** Ends the answers whose worker died, and the ones no worker began. What was reserved for them stays counted: they may have been paid for. */
async function endDead(campaignId?: string) {
  await db
    .update(campaignChatTurn)
    .set({
      state: sql`case when ${campaignChatTurn.state} = 'cancelled' then 'cancelled' else 'failed' end`,
      error: sql`case when ${campaignChatTurn.state} <> 'cancelled' then 'chat_lost' end`,
      finishedAt: new Date(),
    })
    .where(
      and(
        campaignId ? eq(campaignChatTurn.campaignId, campaignId) : undefined,
        isNull(campaignChatTurn.finishedAt),
        or(and(eq(campaignChatTurn.state, "waiting"), lt(campaignChatTurn.createdAt, ago(LOST_MS))), and(inArray(campaignChatTurn.state, ["writing", "cancelled"]), lt(campaignChatTurn.beatAt, ago(DEAD_MS)))),
      ),
    );
}

/** Worker (every minute): ends dead answers and returns the questions whose job may be lost. */
export async function waitingQuestions(): Promise<string[]> {
  await endDead();
  return (await db.select({ id: campaignChatTurn.id }).from(campaignChatTurn).where(and(eq(campaignChatTurn.state, "waiting"), lt(campaignChatTurn.createdAt, ago(10_000))))).map((t) => t.id);
}

// ---- Answering (worker, queue `campaign-chat`)

export type AnswerDeps = { ask?: typeof messages; stop?: AbortSignal; saveMs?: number };
type Claimed = typeof campaignChatTurn.$inferSelect;
type Answered = { error: string } | { answer: string; actions: ChatAction[]; cut: boolean };
type Ended = Answered & { costKnown: boolean };

/** What a call is charged: what the provider said, else the most it can have been. Only a call that surely never ran is free. */
function chargeOf(model: Claimed["model"], outcome: MessageOutcome, reserved: number): { cost: number; known: boolean } {
  const { cost, usage, free } = outcome.ok ? { ...outcome.value, free: false } : { cost: null, usage: undefined, free: false, ...outcome.error };
  if (cost !== null) return { cost, known: true };
  if (free) return { cost: 0, known: true };
  if (!usage) return { cost: reserved, known: false };
  return "output" in usage ? { cost: costOf(model, usage), known: true } : { cost: costOf(model, { ...usage, output: MAX_ANSWER_TOKENS }), known: false };
}

/** Reads the campaign, asks and settles what it cost. */
async function answered({ id, chatId, campaignId, since, until, question, locale, model, createdById, accessEnds: ends, createdAt }: Claimed, ask: typeof messages, onText: (text: string) => void, signal: AbortSignal): Promise<Ended> {
  const failed = (error: string): Ended => ({ error, costKnown: true });
  const period = { since, until };
  const sources = await readSources(campaignId, period);
  if (!sources) return failed("not_found");
  const { data, refs } = buildContext(sources);
  await db.update(campaignChatTurn).set({ dataAt: sources.account.syncedAt }).where(eq(campaignChatTurn.id, id));
  const earlier = await db
    .select({ question: campaignChatTurn.question, answer: campaignChatTurn.answer, since: campaignChatTurn.since, until: campaignChatTurn.until, dataAt: campaignChatTurn.dataAt })
    .from(campaignChatTurn)
    .where(and(eq(campaignChatTurn.chatId, chatId), lt(campaignChatTurn.createdAt, createdAt), ne(campaignChatTurn.answer, "")))
    .orderBy(desc(campaignChatTurn.createdAt))
    .limit(HISTORY);
  const { timeZone, syncedAt } = sources.account;
  const names = new Map([...refs].map(([ref, object]) => [object.id, ref]));
  // With the leads as they are now: somebody may have become one since.
  const { texts } = await withoutPeople([...earlier.flatMap((t) => [t.question, t.answer]), question], await peopleOf(sources.account.id), locale);
  const history = earlier.map((t, i) => ({ question: texts[2 * i], answer: texts[2 * i + 1], period: { since: t.since, until: t.until }, readAt: hourOf(t.dataAt, timeZone) })).reverse();
  const marker = markerOf(chatId);
  const input = { model, system: systemPrompt(locale), messages: conversation(data, sources.pictures, (adId) => names.get(adId), history, { question: texts[texts.length - 1], period, readAt: hourOf(syncedAt, timeZone) }, marker), maxTokens: MAX_ANSWER_TOKENS };
  const blocks = input.messages.flatMap((m) => m.content);
  const reserved = ceilingOf(model, input.system.length + blocks.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0), blocks.filter((b) => b.type === "image").length);
  const setting = await runwareSetting();
  if (!setting) return failed("ai_not_configured");
  // Asked last, before anything is reserved or paid.
  const reservation = await db.transaction(async (tx): Promise<{ id: string } | { error: string }> => {
    // Stopped or removed while the data were read: nothing is asked. Locked, so that a stop comes before this or finds the call.
    const [turn] = await tx.select({ state: campaignChatTurn.state }).from(campaignChatTurn).where(eq(campaignChatTurn.id, id)).for("update");
    if (turn?.state !== "writing") return { error: "chat_lost" };
    if (createdById === null || !(await stillStands(createdById, ends)(tx))) return { error: "access_ended" };
    const row = await reserveCost(tx, { name: "runware", budgetUsd: setting.budgetUsd }, { kind: "chat", memberId: createdById, taskUuid: id }, reserved);
    return row ? { id: row } : { error: "budget_reached" };
  });
  if ("error" in reservation) return failed(reservation.error);
  const outcome = await ask(setting.key, input, { onText: (text) => onText(shownAnswer(text, marker, false)), signal });
  const { cost, known } = chargeOf(model, outcome, reserved);
  await settleCost(reservation.id, cost);
  if (!outcome.ok) return { error: outcome.error.code, costKnown: known };
  const { text, stop } = outcome.value;
  if (stop === "refusal") return { error: "runware_content_refused", costKnown: known };
  const answer = toStorable(shownAnswer(text, marker, true), Infinity).trim();
  // Also when thinking took all there was to write with.
  if (!answer) return { error: "ai_invalid", costKnown: known };
  const cut = stop === "max_tokens";
  return { answer, actions: cut ? [] : suggestedIn(text, marker, refs), cut, costKnown: known };
}

/**
 * Answers one question. Only the job that claims it asks the AI, so a repeated one does nothing and pays nothing. What is
 * written is kept every `saveMs`; an answer that was stopped, or whose conversation was removed, notices then and lets the
 * provider go.
 */
export async function runAnswer(id: string, { ask = messages, stop, saveMs = SAVE_MS }: AnswerDeps = {}): Promise<"done" | "failed" | "cancelled" | "skipped"> {
  const [claimed] = isId(id) ? await db.update(campaignChatTurn).set({ state: "writing", beatAt: new Date() }).where(and(eq(campaignChatTurn.id, id), eq(campaignChatTurn.state, "waiting"))).returning() : [];
  if (!claimed) return "skipped";
  const over = new AbortController();
  const signal = stop ? AbortSignal.any([stop, over.signal]) : over.signal;
  let written = "";
  let kept = "";
  let beat = Date.now();
  const save = async () => {
    const answer = written;
    if (answer === kept && Date.now() - beat < BEAT_MS) return;
    beat = Date.now();
    const [alive] = await db.update(campaignChatTurn).set({ beatAt: new Date(), answer: toStorable(answer, Infinity) }).where(and(eq(campaignChatTurn.id, id), eq(campaignChatTurn.state, "writing"))).returning({ id: campaignChatTurn.id });
    kept = answer;
    if (!alive) over.abort();
  };
  let saving: Promise<void> | null = null;
  // A failed write is tried again by the next round; after too many the answer counts as dead.
  const timer = setInterval(() => (saving ??= save().catch(() => {}).finally(() => (saving = null))), saveMs);
  let ended: Ended;
  let thrown: unknown;
  try {
    ended = await answered(claimed, ask, (text) => void (written = text), signal);
  } catch (error) {
    thrown = error;
    ended = { error: "chat_lost", costKnown: false };
  } finally {
    clearInterval(timer);
  }
  await saving;
  await save().catch(() => {});
  const [turn] = await db.transaction(async (tx) => {
    const mine = eq(campaignChatTurn.id, id);
    const result = "error" in ended ? { state: "failed" as const, error: stop?.aborted ? "chat_lost" : ended.error } : { state: "done" as const, answer: ended.answer, actions: ended.actions, error: ended.cut ? ANSWER_CUT : null };
    await tx.update(campaignChatTurn).set(result).where(and(mine, eq(campaignChatTurn.state, "writing")));
    return tx.update(campaignChatTurn).set({ costKnown: ended.costKnown, finishedAt: sql`coalesce(${campaignChatTurn.finishedAt}, now() at time zone 'UTC')` }).where(and(mine, sql`not ${isActive}`)).returning({ state: campaignChatTurn.state });
  });
  if (thrown) throw thrown;
  return turn?.state === "done" || turn?.state === "failed" ? turn.state : "cancelled";
}

// ---- What the page shows

/** The suggestions that still make sense, as our copy has their objects now: what runs can be paused, a budget is changed where it is held. */
async function standing(found: NonNullable<Awaited<ReturnType<typeof teamCampaign>>>, actions: ChatAction[]): Promise<Map<string, Suggestion>> {
  const still = new Map<string, Suggestion>();
  const ids = (type: ChatAction["type"]) => actions.filter((a) => a.type === type).map((a) => a.id);
  const [sets, ads] = await Promise.all([
    db.select({ id: adset.id, name: adset.name, status: adset.ownStatus, dailyBudget: adset.dailyBudget, lifetimeBudget: adset.lifetimeBudget }).from(adset).where(and(eq(adset.campaignId, found.id), inArray(adset.id, ids("adset")))),
    db.select({ id: ad.id, name: ad.name, status: ad.ownStatus, above: adset.ownStatus }).from(ad).leftJoin(adset, eq(adset.id, ad.adsetId)).where(and(eq(ad.campaignId, found.id), inArray(ad.id, ids("ad")))),
  ]);
  const top = found.status === "with_issues" ? "active" : found.status;
  const off = (status: string | null) => status !== null && status !== "active";
  const objects = [
    { ...found, type: "campaign" as const, status: top, above: false },
    ...sets.map((o) => ({ ...o, type: "adset" as const, above: off(top) })),
    ...ads.map((o) => ({ ...o, type: "ad" as const, name: o.name ?? o.id, dailyBudget: null, lifetimeBudget: null, above: off(top) || off(o.above) })),
  ];
  for (const { type, id, name, status, dailyBudget, lifetimeBudget, above } of objects) {
    const shown = { type, id, name: visible(name), status: status === "active" || status === "paused" ? status : null, budget: heldBudget(dailyBudget, lifetimeBudget, found.currency) };
    if (shown.status === "active" && !above) still.set(`pause ${type} ${id}`, { action: "pause", ...shown });
    if (shown.status && shown.budget) still.set(`budget ${type} ${id}`, { action: "budget", ...shown });
  }
  return still;
}

/** The conversations about a campaign and the questions of one of them; null for a campaign the team does not have. */
export async function chatOf(campaignId: string, chatId: string | null): Promise<ChatView | null> {
  const found = await teamCampaign(campaignId);
  if (!found) return null;
  await endDead(campaignId);
  const first = <T>(column: T) => sql`(array_agg(${column} order by ${campaignChatTurn.createdAt}, ${campaignChatTurn.id}))[1]`;
  const [access, { available }, conversations, turns] = await Promise.all([
    accessFor(found.accountId),
    aiTextStatus(),
    db
      .select({ id: campaignChatTurn.chatId, title: sql<string>`left(${first(campaignChatTurn.question)}, 200)`, by: sql<string | null>`${first(user.name)}`, at: max(campaignChatTurn.createdAt), costUsd: sql`coalesce(sum(${generationCost.cost}), 0)`.mapWith(Number), turns: count() })
      .from(campaignChatTurn)
      .leftJoin(user, eq(user.id, campaignChatTurn.createdById))
      .leftJoin(generationCost, paidFor)
      .where(eq(campaignChatTurn.campaignId, campaignId))
      .groupBy(campaignChatTurn.chatId)
      .orderBy(desc(max(campaignChatTurn.createdAt)))
      .limit(CONVERSATIONS),
    isId(chatId)
      ? db.select({ turn: campaignChatTurn, by: user.name, cost: generationCost.cost }).from(campaignChatTurn).leftJoin(user, eq(user.id, campaignChatTurn.createdById)).leftJoin(generationCost, paidFor).where(and(eq(campaignChatTurn.campaignId, campaignId), eq(campaignChatTurn.chatId, chatId))).orderBy(asc(campaignChatTurn.createdAt), asc(campaignChatTurn.id))
      : [],
  ]);
  const canChange = access === "ok";
  const actions = canChange ? turns.flatMap(({ turn }) => turn.actions) : [];
  const still = actions.length ? await standing(found, actions) : new Map<string, Suggestion>();
  return {
    ready: available.includes("runware"),
    canChange,
    currency: found.currency,
    conversations: conversations.map((c) => ({ ...c, at: (c.at as Date).toISOString() })),
    turns: turns.map(({ turn: { id, question, hidden, state, answer, model, error, since, until, dataAt, costKnown, finishedAt, createdAt, actions }, by, cost }) => ({
      id, question, hidden, state, answer, model, error, by,
      suggestions: actions.flatMap(({ action, type, id }) => still.get(`${action} ${type} ${id}`) ?? []),
      period: { since, until },
      dataAt: dataAt?.toISOString() ?? null,
      costUsd: finishedAt ? Number(cost ?? 0) : null,
      // Nothing in the ledger: the AI was never asked.
      costKnown: costKnown || cost === null,
      at: createdAt.toISOString(),
    })),
  };
}
