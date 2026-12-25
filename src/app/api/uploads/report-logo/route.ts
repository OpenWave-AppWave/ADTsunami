import { memberForRead, memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { readCapped } from "@/lib/read-capped";
import { MAX_LOGO } from "@/lib/report/limits";
import { reportBrand, saveReportLogo } from "@/lib/report-brand";

const STATUS: Record<string, number> = { logo_too_large: 413, logo_invalid: 415, logo_too_small: 422 };
const refused = (error: string) => Response.json({ ok: false, error }, { status: STATUS[error] ?? 400 });

/** The team's logo in PDF reports, for the page that sets it: members only, a fixed image type, never sniffed. */
export async function GET(request: Request) {
  if (!(await memberForRead(request))) return unauthorized();
  const { logo } = await reportBrand();
  if (!logo) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(logo.data), { headers: { "Content-Type": logo.type, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
}

/** A new logo: the file is the body. Outside the proxy like the other uploads, so the session and origin are checked here. */
export async function POST(request: Request) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  if (!allow(`report-logo:${member.id}`, 20, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const bytes = await readCapped(request, MAX_LOGO);
  if (!bytes) return refused(bytes === false ? "logo_too_large" : "invalid");
  const result = await withoutQueryValues(saveReportLogo(member.id, bytes));
  return result.ok ? Response.json(result) : refused(result.error);
}
