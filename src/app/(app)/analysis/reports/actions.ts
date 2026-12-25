"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseAnalysisFilters, PERIODS } from "@/lib/ad-analysis";
import { syncWindow } from "@/lib/ads-sync";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { draftComment } from "@/lib/report/comment";
import { MAX_COMMENT } from "@/lib/report/limits";
import { approveReport, changeReport, createReport, deleteReport, MISSING, remakeReport, reportChoice, reportFor, saveComment } from "@/lib/reports";
import { requireMember } from "@/lib/session";
import { statsScopes } from "@/lib/stats";

const requestInput = reportChoice.extend({
  account: z.string().max(32),
  period: z.enum(PERIODS),
  since: z.string().max(10),
  until: z.string().max(10),
  /** What the member was told is missing and goes on without. */
  without: z.array(z.enum(MISSING)).max(MISSING.length),
  /** Pressed "Try again": what failed a moment ago is read once more. */
  again: z.boolean(),
});
export type ReportRequest = z.infer<typeof requestInput>;

/** The account's own days of the chosen period; every draft may read Meta live, so they are counted. */
async function requested(memberId: string, input: ReportRequest) {
  const parsed = requestInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const { account: id, template, locale, without, again, ...period } = parsed.data;
  const account = (await statsScopes()).accounts.find((a) => a.id === id);
  if (!account) return { ok: false, error: "report_untracked" } as const;
  const f = parseAnalysisFilters(period, syncWindow(account.timeZone).until, null);
  if (f.rangeInvalid) return { ok: false, error: "report_range" } as const;
  if (!allow(`report:${memberId}`, 30, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  return { ok: true, request: { accountId: id, period: f.period, template, locale, without }, deps: { again } } as const;
}

/** Freezes the figures in a draft. Waits for Meta's live reads. */
export async function createReportAction(input: ReportRequest): ReturnType<typeof createReport> {
  const { user } = await requireMember();
  const asked = await requested(user.id, input);
  return asked.ok ? withoutQueryValues(createReport(user.id, asked.request, asked.deps)) : asked;
}

/** Another account, period, template or language; the approval goes. */
export async function changeReportAction(id: string, version: number, input: ReportRequest): ReturnType<typeof changeReport> {
  const { user } = await requireMember();
  const asked = await requested(user.id, input);
  return asked.ok ? withoutQueryValues(changeReport(user.id, id, z.number().int().parse(version), asked.request, asked.deps)) : asked;
}

/** The AI's draft of the comment, for the member's field; nothing is saved. */
export async function draftCommentAction(id: string): ReturnType<typeof draftComment> {
  const { user } = await requireMember();
  const row = await withoutQueryValues(reportFor(id));
  return row ? withoutQueryValues(draftComment(user.id, row.frozen, row)) : { ok: false, error: "not_found" };
}

const written = z.object({ id: z.uuid(), version: z.number().int(), comment: z.string().max(MAX_COMMENT * 2) });

export async function saveCommentAction(id: string, version: number, comment: string) {
  await requireMember();
  const parsed = written.safeParse({ id, version, comment });
  if (!parsed.success) return { ok: false, error: "report_comment_long" } as const;
  const result = await withoutQueryValues(saveComment(id, version, parsed.data.comment));
  revalidatePath(`/analysis/reports/${id}`);
  return result;
}

export async function approveReportAction(id: string, version: number, comment: string) {
  const { user } = await requireMember();
  const parsed = written.safeParse({ id, version, comment });
  if (!parsed.success) return { ok: false, error: "report_comment_long" } as const;
  if (!allow(`report-make:${user.id}`, 30, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(approveReport(user.id, id, version, parsed.data.comment));
  revalidatePath(`/analysis/reports/${id}`);
  return result;
}

export async function remakeReportAction(id: string) {
  const { user } = await requireMember();
  if (!allow(`report-make:${user.id}`, 30, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(remakeReport(id));
  revalidatePath("/analysis/reports", "layout");
  return result;
}

export async function deleteReportAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(deleteReport(user.id, id));
  revalidatePath("/analysis/reports");
  return result;
}
