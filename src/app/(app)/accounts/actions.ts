"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { REFRESH_GAP_MS, removeAdAccount, requestSync, restoreAdAccount, setSource, setTracked } from "@/lib/ad-accounts";
import { requestBackfill } from "@/lib/ad-backfill";
import { createView, deleteView, renameView } from "@/lib/analysis-views";
import { withoutQueryValues } from "@/lib/db";
import { queueRefresh } from "@/lib/jobs";
import { allow, giveBack } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const accountId = z.string().regex(/^\d{1,32}$/);

export async function setTrackedAction(id: string, tracked: boolean) {
  const { user } = await requireMember();
  const parsed = z.object({ id: accountId, tracked: z.boolean() }).safeParse({ id, tracked });
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(setTracked(parsed.data.id, parsed.data.tracked, user.id));
  if (result.ok && parsed.data.tracked) await queueRefresh(parsed.data.id);
  revalidatePath("/accounts", "layout");
  return result;
}

export async function setSourceAction(id: string, connectionId: string) {
  const { user } = await requireMember();
  if (!allow(`ads-source:${user.id}`, 20, 60 * 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ id: accountId, connectionId: z.uuid() }).safeParse({ id, connectionId });
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(setSource(parsed.data.id, parsed.data.connectionId, user.id));
  if (result.ok) await queueRefresh(parsed.data.id);
  revalidatePath("/accounts", "layout");
  return result;
}

/** Asks the worker for a fresh sync (1 per account per 5 minutes, 20 per member per hour). */
export async function requestRefreshAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  // `requestSync` measures the gap from a request that still waits; a quick sync has already answered it.
  const gap = `refresh-account:${parsed.data}`;
  if (!allow(gap, 1, REFRESH_GAP_MS)) return { ok: false, error: "refresh_too_soon" } as const;
  const result = await withoutQueryValues(requestSync(parsed.data, user.id));
  if (result.ok) await queueRefresh(parsed.data);
  else giveBack(gap);
  revalidatePath(`/accounts/${parsed.data}`);
  return result;
}

/** "Fetch older data" (feature 020): asks the worker to read older months; idempotent while one runs. */
export async function requestBackfillAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(requestBackfill(parsed.data, user.id));
  revalidatePath(`/accounts/${parsed.data}`);
  return result;
}

/** Saves the analysis filters under a name for the whole team (feature 020). */
export async function createViewAction(name: string, query: string) {
  const { user } = await requireMember();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
  const result = await withoutQueryValues(createView(user.id, { name, query }, today));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function renameViewAction(id: string, name: string) {
  await requireMember();
  const result = await withoutQueryValues(renameView({ id, name }));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function deleteViewAction(id: string) {
  await requireMember();
  const result = await withoutQueryValues(deleteView(id));
  if (result.ok) revalidatePath("/accounts", "layout");
  return result;
}

export async function removeAdAccountAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeAdAccount(parsed.data, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}

export async function restoreAdAccountAction(id: string) {
  const { user } = await requireMember();
  const parsed = accountId.safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(restoreAdAccount(parsed.data, user.id));
  revalidatePath("/accounts", "layout");
  return result;
}
