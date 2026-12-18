"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { changeRequest } from "@/lib/ad-changes";
import { saveAiText } from "@/lib/ai-text";
import { withoutQueryValues } from "@/lib/db";
import { isLocale } from "@/lib/locale";
import { runPlan } from "@/lib/manager/plan";
import { createTest, decideTest, saveAutopilot, saveGoal, saveManagerRules, setAutopilotAllowed } from "@/lib/manager/settings";
import { applyRecommendation, dismissRecommendation } from "@/lib/manager/view";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

// The AI manager (feature 019). Each action starts with `requireMember()` and validates its input; settings write an
// `account_event` in their transaction (lib/manager/settings.ts, lib/ai-text.ts).

const accountId = z.string().regex(/^\d{1,32}$/);
const done = <T extends { ok: boolean }>(result: T) => {
  if (result.ok) revalidatePath("/manager");
  return result;
};

/** "Przelicz plan": the plan now, with the AI's texts at most once an hour per account (called through `runLong`). */
export async function recomputePlanAction(id: string) {
  const { user } = await requireMember();
  if (!accountId.safeParse(id).success) return { ok: false, error: "not_found" } as const;
  if (!allow(`manager-run:${user.id}`, 10, 10 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  return done(await withoutQueryValues(runPlan(id, { ai: true, memberId: user.id, locale: isLocale(user.locale) ? user.locale : "pl" })));
}

/** Confirms a recommendation's previewed change (feature 014 dialog); the row then points at its change. */
export async function applyRecommendationAction(id: string, input: unknown) {
  const { user } = await requireMember();
  const parsed = changeRequest.safeParse(input);
  if (!z.uuid().safeParse(id).success || !parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(applyRecommendation(user.id, id, parsed.data));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function dismissRecommendationAction(id: string, reason: string) {
  const { user } = await requireMember();
  const parsed = z.object({ id: z.uuid(), reason: z.string().trim().max(300) }).safeParse({ id, reason });
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  return done(await dismissRecommendation(user.id, parsed.data.id, parsed.data.reason));
}

export async function saveAiTextAction(provider: string, model: string) {
  const { user } = await requireMember();
  return done(await saveAiText(user.id, { provider, model: typeof model === "string" ? model.trim() : model }));
}

export async function saveGoalAction(id: string, input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveGoal(user.id, id, input)));
}

export async function saveRulesAction(input: unknown) {
  const { user } = await requireMember();
  return done(await saveManagerRules(user.id, input));
}

export async function saveAutopilotAction(id: string, input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveAutopilot(user.id, id, input)));
}

export async function setAutopilotAllowedAction(enabled: boolean) {
  const { user } = await requireMember();
  return done(await setAutopilotAllowed(user.id, enabled));
}

export async function createTestAction(input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(createTest(user.id, input)));
}

export async function decideTestAction(input: unknown) {
  const { user } = await requireMember();
  return done(await decideTest(user.id, input));
}
