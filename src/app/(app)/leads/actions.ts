"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CONTACT_KINDS, LEAD_STAGES } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { addNote, eraseLead, logContact, setFollowUp, updateLead } from "@/lib/leads";
import { deleteRecording, retryRecording } from "@/lib/recordings";
import { requireMember } from "@/lib/session";

const leadId = z.uuid();
const invalid = { ok: false, error: "invalid" } as const;

const changeInput = z
  .object({
    stage: z.enum(LEAD_STAGES).optional(),
    ownerId: z.string().max(100).nullable().optional(),
    inCrm: z.boolean().optional(),
    crmRef: z.string().max(500).nullable().optional(),
    value: z.string().trim().max(20).nullable().optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
    // The meeting time as an exact instant (ISO), computed in the member's browser time zone.
    meetingAt: z.iso.datetime().nullable().optional(),
  })
  .strict();
/** What the lead page changes at once; omitted fields stay. */
export type LeadChangeInput = z.input<typeof changeInput>;

// The navigation's New count sits in the (app) layout: every change refreshes it together with the lead.
const refresh = () => revalidatePath("/", "layout");

/** Stage, owner, In CRM (+ link), value (+ currency) and meeting time at the version the member saw; `changed` when it moved on. */
export async function updateLeadAction(id: string, version: number, change: LeadChangeInput) {
  const { user } = await requireMember();
  const parsed = z.object({ id: leadId, version: z.number().int().positive(), change: changeInput }).safeParse({ id, version, change });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(updateLead(parsed.data.id, user.id, parsed.data.version, parsed.data.change));
  if (result.ok) refresh();
  return result;
}

/** Logs a call, email, message or meeting with an optional note; a New lead moves to Contacted. */
export async function logContactAction(id: string, kind: string, note: string) {
  const { user } = await requireMember();
  const parsed = z.object({ id: leadId, kind: z.enum(CONTACT_KINDS), note: z.string().max(5000) }).safeParse({ id, kind, note });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(logContact(parsed.data.id, user.id, parsed.data.kind, parsed.data.note || null));
  if (result.ok) refresh();
  return result;
}

export async function addNoteAction(id: string, body: string) {
  const { user } = await requireMember();
  const parsed = z.object({ id: leadId, body: z.string().trim().min(1).max(5000) }).safeParse({ id, body });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(addNote(parsed.data.id, user.id, parsed.data.body));
  if (result.ok) refresh();
  return result;
}

/** Sets the next contact time (ISO, computed in the member's browser time zone) or clears it (null). */
export async function setFollowUpAction(id: string, version: number, at: string | null) {
  const { user } = await requireMember();
  const parsed = z.object({ id: leadId, version: z.number().int().positive(), at: z.iso.datetime().nullable() }).safeParse({ id, version, at });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(setFollowUp(parsed.data.id, user.id, parsed.data.version, parsed.data.at ? new Date(parsed.data.at) : null));
  if (result.ok) refresh();
  return result;
}

/** Deletes a call recording: its row, transcript, summary and files (feature 018). */
export async function deleteRecordingAction(id: string) {
  await requireMember();
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(deleteRecording(parsed.data));
  if (result.ok) refresh();
  return result;
}

/** Sends a recording to the worker again after a passing failure (or a missing summary). */
export async function retryRecordingAction(id: string) {
  await requireMember();
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(retryRecording(parsed.data));
  if (result.ok) refresh();
  return result;
}

/** Erases the lead's personal data in place (FR-011); the page then shows the erased lead. */
export async function eraseLeadAction(id: string) {
  const { user } = await requireMember();
  const parsed = leadId.safeParse(id);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(eraseLead(parsed.data, user.id));
  if (result.ok) refresh();
  return result;
}
