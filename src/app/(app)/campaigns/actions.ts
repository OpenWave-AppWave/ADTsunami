"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { applyChange, changeRequest, previewChange } from "@/lib/ad-changes";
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
