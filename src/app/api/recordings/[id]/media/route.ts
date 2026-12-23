import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { rangeAnswer } from "@/lib/media-files";
import { recordingFile } from "@/lib/recordings";

// A playing recording asks for many byte ranges while seeking.
const PER_MINUTE = 300;

/** A call recording's original (feature 018), with HTTP byte ranges (206) for seeking; members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/recordings/[id]/media">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`recording-media:${member.id}`, PER_MINUTE, 60_000)) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  const file = await withoutQueryValues(recordingFile((await params).id));
  if (!file) return new Response(null, { status: 404 });
  const name = file.fileName.replace(/[^\p{L}\p{N} ._()-]/gu, "_");
  return rangeAnswer(request, file, { "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}` });
}
