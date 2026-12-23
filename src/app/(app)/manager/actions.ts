"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { changeRequest } from "@/lib/ad-changes";
import { saveAiText } from "@/lib/ai-text";
import { withoutQueryValues } from "@/lib/db";
import { isLocale } from "@/lib/locale";
import { createBuild, previewBuildPublish, publishBuild, saveBuildCopy } from "@/lib/manager/builder";
import { auditOffer, saveOffer } from "@/lib/manager/offer";
import { runPlan } from "@/lib/manager/plan";
import { createTest, decideTest, saveAutopilot, saveGoal, saveManagerRules, setAutopilotAllowed } from "@/lib/manager/settings";
import { applyRecommendation, dismissRecommendation } from "@/lib/manager/view";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

// The AI manager (feature 019). Each action starts with `requireMember()` and validates its input; settings write an
// `account_event` in their transaction (lib/manager/settings.ts, lib/ai-text.ts).

const accountId = z.string().regex(/^\d{1,32}$/);
const done = <T extends { ok: boolean }>(result: T) => {
  if (result.ok) revalidatePath("/manager");
  return result;
};

/** "Odśwież": an account's plan now, with the AI's texts (unless `ai` is false) at most once an hour (called through `runLong`). */
export async function recomputePlanAction(id: string, ai = true) {
  const { user } = await requireMember();
  if (!accountId.safeParse(id).success) return { ok: false, error: "not_found" } as const;
  // Per account: one press refreshes every account the plan shows.
  if (!allow(`manager-run:${user.id}:${id}`, 10, 10 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  return done(await withoutQueryValues(runPlan(id, { ai: ai !== false, memberId: user.id, locale: isLocale(user.locale) ? user.locale : "pl" })));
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
  return done(await withoutQueryValues(dismissRecommendation(user.id, parsed.data.id, parsed.data.reason)));
}

export async function saveAiTextAction(provider: string, model: string) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveAiText(user.id, { provider, model: typeof model === "string" ? model.trim() : model })));
}

export async function saveGoalAction(id: string, input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveGoal(user.id, id, input)));
}

export async function saveRulesAction(input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveManagerRules(user.id, input)));
}

export async function saveAutopilotAction(id: string, input: unknown) {
  const { user, session } = await requireMember();
  return done(await withoutQueryValues(saveAutopilot(user.id, id, input, (tx) => stillSignedIn(tx, user.id, session.id))));
}

export async function setAutopilotAllowedAction(enabled: boolean) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(setAutopilotAllowed(user.id, enabled)));
}

export async function createTestAction(input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(createTest(user.id, input)));
}

export async function decideTestAction(input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(decideTest(user.id, input)));
}

// ---- Phase B: the offer audit and the campaign builder

/** Saves the offer of an account (or the team's default with null) as a new row; the latest wins. */
export async function saveOfferAction(id: string | null, input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveOffer(user.id, id, input)));
}

/** "Oceń ofertę": the AI's value-equation scorecard of a saved offer (called through `runLong`). */
export async function auditOfferAction(offerId: string) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(auditOffer(user.id, offerId)));
}

/** The builder's inputs → budget and 3–5 distinct concepts, stored as a draft (called through `runLong`). */
export async function createBuildAction(input: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(createBuild(user.id, input)));
}

/** A member's edit of a draft's concepts (a new generator version). */
export async function saveBuildCopyAction(buildId: string, pkg: unknown) {
  const { user } = await requireMember();
  return done(await withoutQueryValues(saveBuildCopy(user.id, buildId, pkg)));
}

/** The publish summary, checked and recorded on the server (nothing is created; 30 per minute per member). */
export async function previewBuildPublishAction(input: unknown) {
  const { user } = await requireMember();
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewBuildPublish(user.id, input));
}

/** Creates the confirmed draft in Meta through 015, everything paused (5 builds per member per hour). */
export async function publishBuildAction(input: unknown) {
  const { user } = await requireMember();
  if (!allow(`build-publish:${user.id}`, 5, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(publishBuild(user.id, input));
  revalidatePath("/", "layout");
  return result;
}
