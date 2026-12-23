import { memberForRead, unauthorized } from "@/lib/api-auth";
import { csvRow } from "@/lib/csv";
import { db, withoutQueryValues } from "@/lib/db";
import { exportLeadRows, parseLeadFilters } from "@/lib/leads";
import { allow } from "@/lib/rate-limit";
import { getSession } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

const HEADER = [
  "created_time",
  "meta_lead_id",
  "stage",
  "full_name",
  "email",
  "phone",
  "owner",
  "in_crm",
  "crm_ref",
  "value",
  "currency",
  "first_contact_at",
  "meeting_booked_at",
  "meeting_at",
  "no_show_at",
  "qualified_at",
  "won_at",
  "closed_at",
  "ad_account_id",
  "campaign_id",
  "campaign",
  "ad_set",
  "ad_id",
  "ad",
  "form_id",
  "form",
  "organic",
  "platform",
  "erased",
  "answers",
  "excluded_from_stats",
];

/** The current filter as CSV (FR-010): session required, 10 per member per hour, UTF-8 with BOM, at most 50,000 rows. */
export async function GET(request: Request) {
  const member = await memberForRead(request);
  const sessionId = (await getSession())?.session.id;
  if (!member || !sessionId) return unauthorized();
  if (!allow(`leads-export:${member.id}`, 10, 3_600_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const rows = exportLeadRows(parseLeadFilters(new URL(request.url).searchParams, member.id));
  const encoder = new TextEncoder();
  let started = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        controller.enqueue(encoder.encode(`\uFEFF${csvRow(HEADER)}`));
        return;
      }
      // A reader may take its time: each batch asks again whether they may still have it.
      if (!(await withoutQueryValues(db.transaction((tx) => stillSignedIn(tx, member.id, sessionId))))) {
        await rows.return(undefined);
        return controller.error(new Error("signed out"));
      }
      // The search text and the rows are personal data: a failed query never carries them into a log.
      const next = await withoutQueryValues(rows.next());
      if (next.done) return controller.close();
      const lines = next.value.map((r) =>
        csvRow([
          r.createdTime,
          r.metaLeadId,
          r.stage,
          r.fullName,
          r.email,
          r.phone,
          r.ownerName,
          r.inCrm,
          r.crmRef,
          r.value,
          r.currency,
          r.firstContactAt,
          r.meetingBookedAt,
          r.meetingAt,
          r.noShowAt,
          r.qualifiedAt,
          r.wonAt,
          r.closedAt,
          r.adAccountId,
          r.campaignId,
          r.campaignName,
          r.adsetName,
          r.adId,
          r.adName,
          r.formId,
          r.formName,
          r.organic,
          r.platform,
          r.erased,
          r.answers.map((a) => `${a.question}: ${a.answer}`).join("\n"),
          r.excludedAt !== null,
        ]),
      );
      controller.enqueue(encoder.encode(lines.join("")));
    },
    async cancel() {
      await rows.return(undefined);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
