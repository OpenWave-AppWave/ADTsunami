"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { applyBulkStatus, applyChange, BULK_MAX, bulkStatusRequest, changeRequest, previewBulkStatus, previewChange, syncSoon } from "@/lib/ad-changes";
import type { AdValues } from "@/lib/ad-content";
import { adEditRequest, adValues, applyAdEdit, previewAdEdit } from "@/lib/ad-content-edit";
import { applyCopy, copyRequest, previewCopy } from "@/lib/ad-copy";
import { applyEdit, editRequest, editValues, previewEdit, searchPlaces } from "@/lib/ad-edit";
import type { EditValues } from "@/lib/ad-edit-text";
import { applyRemove, previewRemove, removeRequest } from "@/lib/ad-remove";
import { applySwitchOn, previewSwitchOn, switchOnRequest } from "@/lib/ad-switch-on";
import { campaignGoalForm, type CampaignGoalInput, type GoalSeen, goalSeen, saveCampaignGoal } from "@/lib/campaign-goal";
import { withoutQueryValues } from "@/lib/db";
import { queueRefresh } from "@/lib/jobs";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { stillSignedIn } from "@/lib/team";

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
  const { user, session } = await requireMember();
  const parsed = changeRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  // Before the reads a change starts with; `applyChange` limits the changes themselves.
  if (!allow(`ad-change:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(applyChange(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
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
  const { user, session } = await requireMember();
  const parsed = bulkStatusRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const results = await withoutQueryValues(applyBulkStatus(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (results.some((r) => r.outcome.ok)) revalidatePath("/", "layout");
  return { ok: true, results } as const;
}

/** An ad together with what holds it back (feature 032): three objects read live, like three changes' dialogs. */
export async function previewSwitchOnAction(_type: string, id: string) {
  const { user } = await requireMember();
  if (!metaId.safeParse(id).success) return { ok: false, error: "not_found" } as const;
  if (![1, 2, 3].every(() => readsLeft(user.id))) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewSwitchOn(user.id, id));
}

/** Confirms it; the same key again answers with the same result and changes nothing more. */
export async function applySwitchOnAction(input: unknown) {
  const { user, session } = await requireMember();
  const parsed = switchOnRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(applySwitchOn(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (!result.ok) return result;
  if (result.steps.some((s) => s.state === "unsure")) {
    // The next sync says what became of it: it starts now, not with the worker's next round.
    await syncSoon(result.adAccountId);
    await queueRefresh(result.adAccountId);
  }
  revalidatePath("/", "layout");
  return result;
}

// ---- Edit, copy, archive and delete (feature 022): each a live preview, then one confirmation under its key, with the
// same limits per minute as a change's dialog.

const readsLeft = (memberId: string) => allow(`ad-change-preview:${memberId}`, 30, 60_000);
const changesLeft = (memberId: string) => allow(`ad-change:${memberId}`, 30, 60_000);

/** What an edit would change, after Meta said it would take it. */
export async function previewEditAction(type: string, id: string, values: EditValues): ReturnType<typeof previewEdit> {
  const { user } = await requireMember();
  const parsed = z.object({ target: target.extend({ type: z.enum(["campaign", "adset"]) }), values: editValues }).safeParse({ target: { type, id }, values });
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewEdit(user.id, parsed.data.target, parsed.data.values));
}

export async function applyEditAction(input: z.input<typeof editRequest>): ReturnType<typeof applyEdit> {
  const { user, session } = await requireMember();
  const parsed = editRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyEdit(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** The same for what an ad shows: its texts, button, link, form and picture. */
export async function previewAdEditAction(id: string, values: AdValues): ReturnType<typeof previewAdEdit> {
  const { user } = await requireMember();
  const parsed = z.object({ id: metaId, values: adValues }).safeParse({ id, values });
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewAdEdit(user.id, parsed.data.id, parsed.data.values));
}

export async function applyAdEditAction(input: z.input<typeof adEditRequest>): ReturnType<typeof applyAdEdit> {
  const { user, session } = await requireMember();
  const parsed = adEditRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyAdEdit(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** Countries, regions, cities and postcodes by name, in the member's language. */
export async function searchPlacesAction(accountId: string, q: string): ReturnType<typeof searchPlaces> {
  const { user } = await requireMember();
  const parsed = z.object({ accountId: metaId, q: z.string().trim().min(2).max(100) }).safeParse({ accountId, q });
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!allow(`ad-places:${user.id}`, 60, 60_000)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(searchPlaces(user.id, parsed.data.accountId, parsed.data.q, (await getLocale()) === "pl" ? "pl_PL" : "en_US"));
}

export async function previewCopyAction(type: string, id: string): ReturnType<typeof previewCopy> {
  const { user } = await requireMember();
  const parsed = target.safeParse({ type, id });
  if (!parsed.success) return { ok: false, error: "not_found" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewCopy(user.id, parsed.data));
}

export async function applyCopyAction(input: z.input<typeof copyRequest>): ReturnType<typeof applyCopy> {
  const { user, session } = await requireMember();
  const parsed = copyRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues.some((i) => i.path[0] === "name") ? "name_invalid" : "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyCopy(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok || result.made) revalidatePath("/", "layout");
  return result;
}

export async function previewRemoveAction(type: string, id: string): ReturnType<typeof previewRemove> {
  const { user } = await requireMember();
  const parsed = target.safeParse({ type, id });
  if (!parsed.success) return { ok: false, error: "not_found" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewRemove(user.id, parsed.data));
}

export async function applyRemoveAction(input: z.input<typeof removeRequest>): ReturnType<typeof applyRemove> {
  const { user, session } = await requireMember();
  const parsed = removeRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyRemove(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

// ---- The most a lead of a campaign may cost (feature 025): our own setting, nothing goes to Meta.

export async function campaignGoalAction(id: string) {
  await requireMember();
  const [form, mail] = await Promise.all([withoutQueryValues(campaignGoalForm(id)), smtpStatus()]);
  return form.ok ? { ...form, mailOff: mail === null } : form;
}

export async function saveCampaignGoalAction(id: string, input: CampaignGoalInput) {
  const { user } = await requireMember();
  if (!input) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(saveCampaignGoal(user.id, id, input));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

/** `seen`: what the question said about the maximum. */
export async function removeCampaignGoalAction(id: string, seen: GoalSeen) {
  const { user } = await requireMember();
  const said = goalSeen.safeParse(seen);
  if (!said.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(saveCampaignGoal(user.id, id, null, said.data));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
