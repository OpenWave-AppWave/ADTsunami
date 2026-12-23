import { videoFile } from "@/lib/ad-videos";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { rangeAnswer } from "@/lib/media-files";
import { allow } from "@/lib/rate-limit";

// A playing video asks for many byte ranges while seeking.
const PER_MINUTE = 300;

/** A member's own video for an ad (feature 022), with HTTP byte ranges for seeking; members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/videos/[id]">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`video-media:${member.id}`, PER_MINUTE, 60_000)) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  const file = await withoutQueryValues(videoFile((await params).id));
  return file ? rangeAnswer(request, file) : new Response(null, { status: 404 });
}
