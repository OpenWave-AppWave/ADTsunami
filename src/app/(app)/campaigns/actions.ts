"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { applyBulkStatus, applyChange, BULK_MAX, bulkStatusRequest, changeRequest, previewBulkStatus, previewChange } from "@/lib/ad-changes";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const target = z.object({ type: z.enum(["campaign", "adset", "ad"]), id: z.string().regex(/^\d{1,32}$/) });

/** The change dialog's preview: the object read live from Meta now (30 per minute per member; called through `runLong`). */
export async function previewAdChangeAction(type: string, id: string) {
  const { user } = await requireMember();
  const parsed = target.safeParse({ type, id });
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  if (!allow(`ad-change-preview:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewChange(user.id, parsed.data));
}

/** Confirms a previewed change (feature 014); its key makes a retry or a second click change nothing more. */
export async function applyAdChangeAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = changeRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  // Before the reads a change starts with; `applyChange` limits the changes themselves.
  if (!allow(`ad-change:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(applyChange(user.id, parsed.data));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

const metaId = z.string().regex(/^\d{1,32}$/);
const selection = z.object({ accountId: metaId, type: z.enum(["campaign", "adset", "ad"]), ids: z.array(metaId).min(1).max(100) });

/**
 * Pausing or resuming several at once (features 020, 022): every selected object of the account read live now
 * (`runLong`). Each counts against the same 30 live reads a minute as one change's dialog, so a bulk dialog cannot read
 * faster than single ones.
 */
export async function previewBulkStatusAction(accountId: string, type: string, ids: string[]) {
  const { user } = await requireMember();
  const parsed = selection.safeParse({ accountId, type, ids });
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const selected = [...new Set(parsed.data.ids)];
  if (selected.length > BULK_MAX) return { ok: false, error: "too_many_ads" } as const;
  if (!selected.every(() => allow(`ad-change-preview:${user.id}`, 30, 60_000))) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewBulkStatus(user.id, parsed.data.accountId, parsed.data.type, selected));
}

/** Confirms it: one 014 change per previewed object, each with its own history row and outcome. */
export async function applyBulkStatusAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = bulkStatusRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const results = await withoutQueryValues(applyBulkStatus(user.id, parsed.data));
  if (results.some((r) => r.outcome.ok)) revalidatePath("/", "layout");
  return { ok: true, results } as const;
}
