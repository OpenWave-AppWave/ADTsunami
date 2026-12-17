"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { deleteRule, saveRule, snoozeAlert } from "@/lib/alerts";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

const invalid = { ok: false, error: "invalid" } as const;
const id = z.uuid();

/** Adds a rule (`ruleId` null) or changes one; the input is validated in `saveRule`. */
export async function saveRuleAction(ruleId: string | null, input: unknown) {
  const { user } = await requireMember();
  if (ruleId !== null && !id.safeParse(ruleId).success) return invalid;
  const result = await withoutQueryValues(saveRule(user.id, ruleId, input));
  if (result.ok) revalidatePath("/alerts");
  return result;
}

export async function deleteRuleAction(ruleId: string) {
  const { user } = await requireMember();
  if (!id.safeParse(ruleId).success) return invalid;
  const result = await withoutQueryValues(deleteRule(user.id, ruleId));
  revalidatePath("/alerts");
  return result;
}

/** No notification about this alert for 24 hours. */
export async function snoozeAlertAction(alertId: string) {
  await requireMember();
  if (!id.safeParse(alertId).success) return invalid;
  const result = await withoutQueryValues(snoozeAlert(alertId));
  revalidatePath("/alerts");
  return result;
}
