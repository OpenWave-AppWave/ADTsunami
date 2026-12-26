"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { proposalRequest, proposeForm } from "@/lib/lead-form-proposal";
import { applyArchive, applyForm, archiveRequest, formRef, loadForm, newForm, pageDefaults, previewArchive, previewForm } from "@/lib/lead-forms";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

// Lead forms (feature 022), called through `runLong`: live reads, then one confirmation under the preview's key, with the
// same limits per minute as the changes of campaigns.

const readsLeft = (memberId: string) => allow(`ad-change-preview:${memberId}`, 30, 60_000);
const changesLeft = (memberId: string) => allow(`ad-change:${memberId}`, 30, 60_000);

/** One form as Meta has it now. */
export async function loadFormAction(pageId: string, id: string): ReturnType<typeof loadForm> {
  const { user } = await requireMember();
  const parsed = formRef.safeParse({ pageId, id });
  if (!parsed.success) return { ok: false, error: "form_not_found" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(loadForm(parsed.data));
}

/** What the Page's newest form links to. */
export async function formDefaultsAction(pageId: string): ReturnType<typeof pageDefaults> {
  const { user } = await requireMember();
  const parsed = formRef.shape.pageId.safeParse(pageId);
  if (!parsed.success) return { ok: false, error: "page_not_found" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(pageDefaults(parsed.data));
}

/** The AI's intro, questions and thank-you screen for an offer. */
export async function proposeFormAction(input: z.input<typeof proposalRequest>): ReturnType<typeof proposeForm> {
  const { user } = await requireMember();
  const parsed = proposalRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "offer_missing" };
  return withoutQueryValues(proposeForm(user.id, parsed.data));
}

export async function previewFormAction(input: z.input<typeof newForm>): ReturnType<typeof previewForm> {
  const { user } = await requireMember();
  const parsed = newForm.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewForm(user.id, parsed.data));
}

export async function applyFormAction(key: string): ReturnType<typeof applyForm> {
  const { user, session } = await requireMember();
  const parsed = z.uuid().safeParse(key);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyForm(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function previewArchiveFormAction(pageId: string, id: string): ReturnType<typeof previewArchive> {
  const { user } = await requireMember();
  const parsed = formRef.safeParse({ pageId, id });
  if (!parsed.success) return { ok: false, error: "form_not_found" };
  if (!readsLeft(user.id)) return { ok: false, error: "rate_limited" };
  return withoutQueryValues(previewArchive(user.id, parsed.data));
}

export async function applyArchiveFormAction(input: z.input<typeof archiveRequest>): ReturnType<typeof applyArchive> {
  const { user, session } = await requireMember();
  const parsed = archiveRequest.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  if (!changesLeft(user.id)) return { ok: false, error: "rate_limited" };
  const result = await withoutQueryValues(applyArchive(user.id, parsed.data, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}
