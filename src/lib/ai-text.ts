import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, type AiProvider, AI_PROVIDERS, appSetting, type GENERATION_KINDS, generationCost } from "@/db/schema";
import { monthSpent, prepaidRow, runwareSetting, TEXT_MODEL } from "@/lib/ad-generator/service";
import { db } from "@/lib/db";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import * as openrouter from "@/lib/openrouter";
import { openRouterSetting } from "@/lib/recordings";
import * as runware from "@/lib/runware";
import type { Result, Tx } from "@/lib/team";

// The AI text layer of feature 019 (the manager, the offer audit and the builder) and of the form builder (022): one provider and model chosen by
// the team, JSON answers validated with zod (one repair), every call reserved and settled in `generation_cost` against
// its provider's monthly budget. Prompts and answers are never logged.

export const MODEL_PATTERNS: Record<AiProvider, RegExp> = {
  runware: /^[a-z0-9-]+:[a-z0-9._@-]+$/,
  openrouter: openrouter.MODEL_ID,
};
export const DEFAULT_MODELS: Record<AiProvider, string> = { runware: TEXT_MODEL, openrouter: openrouter.DEFAULT_LLM_MODEL };
export const MODEL_SUGGESTIONS: Record<AiProvider, string[]> = {
  runware: [TEXT_MODEL, "openai:gpt@5.5", "google:gemini@3.8-flash"],
  openrouter: [openrouter.DEFAULT_LLM_MODEL, "anthropic/claude-sonnet-4.6", "openai/gpt-5.5-mini"],
};
/**
 * Price ceilings in USD per million tokens. OpenRouter is asked not to route above them (`max_price`); Runware has no
 * such cap, so its calls are reserved as if it charged them (a dearer model may settle above its reservation).
 */
export const MAX_PRICE = { prompt: 5, completion: 25 };
/** At most what one call costs at the ceilings. */
export const callCeilingUsd = (promptTokens: number, maxTokens: number) => (promptTokens * MAX_PRICE.prompt + maxTokens * MAX_PRICE.completion) / 1e6;
/** Prompt tokens counted generously: 3 characters a token. */
const tokensOf = (...texts: string[]) => Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 3);
const REPAIR_ANSWER_CHARS = 20_000;
const repairPrompt = (user: string, previous: string) =>
  `${user}\n\nYour previous answer (data):\n${previous.slice(0, REPAIR_ANSWER_CHARS)}\n\nIt was not one valid JSON object of the required shape. Answer again with only that JSON object, nothing else.`;

/**
 * What `aiJson` reserves before asking: the answer and one repair at the ceilings; the repair's prompt adds the
 * previous answer, at most `maxTokens` tokens (and 20,000 characters, each at least one token).
 */
export function reservationUsd(system: string, user: string, maxTokens: number) {
  const prompt = tokensOf(system, user);
  return callCeilingUsd(prompt, maxTokens) + callCeilingUsd(tokensOf(system, repairPrompt(user, "")) + Math.min(maxTokens, REPAIR_ANSWER_CHARS), maxTokens);
}

const aiTextSchema = z.object({ provider: z.enum(AI_PROVIDERS), model: z.string().max(100) }).refine((v) => MODEL_PATTERNS[v.provider].test(v.model));
export type AiTextSetting = z.infer<typeof aiTextSchema>;

/** Which providers have a key (the setting can choose only those) and the chosen one; Runware by default. */
export async function aiTextStatus() {
  const [keys, saved] = await Promise.all([
    db.select({ name: appSetting.name }).from(appSetting).where(sql`${appSetting.name} in ('runware', 'openrouter')`),
    readSetting("ai_text", aiTextSchema),
  ]);
  const available = AI_PROVIDERS.filter((p) => keys.some((k) => k.name === p));
  return { available, setting: saved ?? { provider: "runware" as const, model: DEFAULT_MODELS.runware }, saved: saved !== null };
}

export async function saveAiText(memberId: string, input: unknown): Promise<Result> {
  const parsed = aiTextSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_model" };
  const { available } = await aiTextStatus();
  if (!available.includes(parsed.data.provider)) return { ok: false, error: `${parsed.data.provider}_not_configured` };
  await db.transaction(async (tx) => {
    await writeSetting(tx, "ai_text", parsed.data, memberId);
    await tx.insert(accountEvent).values({ type: "ai_text_set", actorId: memberId, detail: `${parsed.data.provider} ${parsed.data.model}` });
  });
  return { ok: true };
}

type Caller = (input: openrouter.ChatJsonInput, options?: openrouter.ChatOptions) => Promise<{ ok: true; value: { text: string; cost: number | null } } | { ok: false; error: { code: string; free?: true; cost?: number } }>;

/** The chosen provider's key, budget and caller; null without a key. */
async function provider(): Promise<{ name: AiProvider; model: string; budgetUsd: number; call: Caller } | null> {
  const { setting } = await aiTextStatus();
  if (setting.provider === "openrouter") {
    const s = await openRouterSetting();
    return s && { name: "openrouter", model: setting.model, budgetUsd: s.budgetUsd, call: (input, options) => openrouter.chatJson(s.key, input, options) };
  }
  const s = await runwareSetting();
  return s && { name: "runware", model: setting.model, budgetUsd: s.budgetUsd, call: (input, options) => runware.textInference(s.key, input, options) };
}

const usd = (value: number) => value.toFixed(6);

/** Reserves `amount` for a call in the ledger, under the provider's budget lock; null when the month's budget has no room for it. */
export async function reserveCost(tx: Tx, { name, budgetUsd }: { name: AiProvider; budgetUsd: number }, row: Pick<typeof generationCost.$inferInsert, "kind" | "memberId" | "taskUuid">, amount: number): Promise<string | null> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${name}_budget`}))`);
  if ((await monthSpent(tx, name)) + amount > budgetUsd + 1e-9) return null;
  const [reserved] = await tx.insert(generationCost).values({ ...row, provider: name, cost: usd(amount) }).returning({ id: generationCost.id });
  return reserved.id;
}
/** Puts what a call was charged in the place of what was reserved for it. */
export const settleCost = (id: string, cost: number) => db.update(generationCost).set({ cost: usd(cost) }).where(eq(generationCost.id, id));

/** The JSON object in a model's text (a ```json fence tolerated), validated; null when it is not one. */
export function parseJson<T>(text: string, schema: z.ZodType<T>): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(text.trim().replace(/^```(?:json)?|```$/g, "")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type AiJsonInput<T> = {
  purpose: Exclude<(typeof GENERATION_KINDS)[number], "copy" | "image" | "chat">;
  system: string;
  user: string;
  schema: z.ZodType<T>;
  memberId: string | null;
  maxTokens: number;
  /** The run it is for (`ad_writing`): a second reservation for it fails. */
  task?: string;
  /** Its cost was reserved with the press that asked for it, under `task`. */
  prepaid?: boolean;
  /** Called with the first answer as it is written; a repair only shows once it is whole. */
  onText?: (text: string) => void;
  signal?: AbortSignal;
};
export type AiJsonResult<T> = { ok: true; data: T; provider: AiProvider; model: string; costUsd: number } | { ok: false; error: string };

/**
 * One JSON answer from the team's AI: reserves two calls in the ledger under the provider's budget lock (over budget:
 * `budget_reached`), asks, repairs once when the answer does not validate, and settles what was charged.
 */
export async function aiJson<T>(input: AiJsonInput<T>, deps: { call?: Caller } = {}): Promise<AiJsonResult<T>> {
  const p = await provider();
  if (!p) return { ok: false, error: "ai_not_configured" };
  const call = deps.call ?? p.call;
  const reservation = reservationUsd(input.system, input.user, input.maxTokens);
  const reserved = input.prepaid && input.task ? await prepaidRow(input.task, p.name) : await db.transaction((tx) => reserveCost(tx, p, { kind: input.purpose, memberId: input.memberId, taskUuid: input.task }, reservation));
  if (!reserved) return { ok: false, error: "budget_reached" };
  let cost = 0;
  const settle = async <R>(result: R) => {
    await settleCost(reserved, cost);
    return result;
  };
  const ask = { model: p.model, system: input.system, maxTokens: input.maxTokens, maxPrice: MAX_PRICE };
  // A provider that does not say what it charged is counted at the call's ceiling.
  const charged = (reported: number | null, user: string) => reported ?? callCeilingUsd(tokensOf(input.system, user), input.maxTokens);
  // A call that failed on the way may have run: it counts at its ceiling unless the provider refused it.
  const lost = (error: { free?: true; cost?: number }, user: string) => void (cost += error.cost ?? (error.free ? 0 : charged(null, user)));
  const { onText, signal } = input;
  const first = await call({ ...ask, user: input.user }, { onText, signal });
  if (!first.ok) lost(first.error, input.user);
  if (!first.ok) return settle({ ok: false as const, error: first.error.code });
  cost += charged(first.value.cost, input.user);
  let data = parseJson(first.value.text, input.schema);
  if (data === null) {
    const user = repairPrompt(input.user, first.value.text);
    const repair = await call({ ...ask, user }, { signal });
    if (!repair.ok) lost(repair.error, user);
    if (!repair.ok) return settle({ ok: false as const, error: repair.error.code });
    cost += charged(repair.value.cost, user);
    data = parseJson(repair.value.text, input.schema);
  }
  if (data === null) return settle({ ok: false as const, error: "ai_invalid" });
  return settle({ ok: true as const, data, provider: p.name, model: p.model, costUsd: cost });
}
