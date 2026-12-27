"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { CONTACT_KINDS, LEAD_STAGES } from "@/db/schema";
import { resendErasure } from "@/lib/connect/erasure";
import { type EnrolConfirmation, enrolLead, previewEnrolment } from "@/lib/connect/enroll";
import { sendRecording } from "@/lib/connect/recordings";
import { type Confirmation, previewSend, resendLead, sendLeads } from "@/lib/connect/send";
import { withoutQueryValues } from "@/lib/db";
import { addNote, eraseLead, logContact, setCounted, setFollowUp, updateLead } from "@/lib/leads";
import { deleteRecording, retryRecording } from "@/lib/recordings";
import { allow } from "@/lib/rate-limit";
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

/** Takes up to a page of leads out of the statistics, or puts them back. */
export async function setCountedAction(ids: string[], counted: boolean) {
  const { user } = await requireMember();
  const parsed = z.object({ ids: z.array(leadId).min(1).max(50), counted: z.boolean() }).safeParse({ ids, counted });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(setCounted(parsed.data.ids, parsed.data.counted, user.id));
  if (result.ok) refresh();
  return result;
}

/** Logs a call, email, message or meeting with an optional note; a New lead moves to Contacted. The same `key` again is the same contact. */
export async function logContactAction(id: string, kind: string, note: string, key: string) {
  const { user } = await requireMember();
  const parsed = z.object({ id: leadId, kind: z.enum(CONTACT_KINDS), note: z.string().max(5000), key: z.uuid() }).safeParse({ id, kind, note, key });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(logContact(parsed.data.id, user.id, parsed.data.kind, parsed.data.note || null, undefined, parsed.data.key));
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

/** What would go to Hydrophone and where it can go there; reads Hydrophone's pipelines, so it may take a while. */
export async function previewSendAction(ids: string[]) {
  const { user } = await requireMember();
  if (!allow(`ocean-send:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewSend(ids));
}

/** Sends the confirmed leads to Hydrophone; the worker delivers them. */
export async function sendLeadsAction(input: Confirmation) {
  const { user } = await requireMember();
  if (!allow(`ocean-send:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(sendLeads(user.id, input));
  if (result.ok) refresh();
  return result;
}

/** Tries once more to deliver a lead Hydrophone could not be reached for. */
export async function resendLeadAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(resendLead(user.id, id));
  // Also after a refusal: it ends the sending.
  refresh();
  return result;
}

/** What would go to MailOcean and its campaigns now. */
export async function previewEnrolmentAction(leadId: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-send:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(previewEnrolment(leadId));
}

/** Adds the lead's person to a campaign in MailOcean, as the member confirmed. */
export async function enrolLeadAction(input: EnrolConfirmation) {
  const { user } = await requireMember();
  if (!allow(`ocean-send:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(enrolLead(user.id, input));
  if (result.ok) refresh();
  return result;
}

/** Tells the other apps once more that this lead's data was erased. */
export async function resendErasureAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(resendErasure(user.id, id));
  if (result.ok) refresh();
  return result;
}

/** Sends one call recording of a lead that is in Hydrophone. */
export async function sendRecordingAction(id: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-send:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(sendRecording(user.id, id));
  if (result.ok) refresh();
  return result;
}
