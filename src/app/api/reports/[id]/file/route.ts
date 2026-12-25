import { memberForRead, unauthorized } from "@/lib/api-auth";
import { rangeAnswer } from "@/lib/media-files";
import { allow } from "@/lib/rate-limit";
import { reportFile } from "@/lib/reports";

/** A finished PDF report as a download: members only, asked on every request; there is no other address for it. */
export async function GET(request: Request, { params }: RouteContext<"/api/reports/[id]/file">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`report-file:${member.id}`, 120, 3_600_000)) return new Response("Too many downloads. Try again in an hour.", { status: 429, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const file = await reportFile((await params).id);
  if (!file) return new Response(null, { status: 404 });
  return rangeAnswer(request, file, { "Content-Disposition": `attachment; filename="${file.name}"` });
}
