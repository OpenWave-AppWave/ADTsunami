import { z } from "zod";
import { startVideo } from "@/lib/ad-videos";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";

const input = z.object({ brief: z.uuid().nullable(), size: z.string().regex(/^\d{1,15}$/).transform(Number), type: z.string().max(200) });
const STATUS: Record<string, number> = { not_found: 404, video_too_large: 413, video_type: 415, videos_full: 409, disk_full: 507 };

/**
 * Opens the upload of a member's own video for an ad (feature 022): `?size=…&type=…`, with `brief` for a new ad; answers
 * its id and the part size. The parts follow as PUT /api/uploads/videos/<id>?offset=N. Outside the proxy (it would
 * buffer bodies), so the session and origin are checked here.
 */
export async function POST(request: Request) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  if (!allow(`video-upload:${member.id}`, 20, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const query = new URL(request.url).searchParams;
  const parsed = input.safeParse({ brief: query.get("brief"), size: query.get("size"), type: query.get("type") });
  if (!parsed.success) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const { brief: briefId, size, type } = parsed.data;
  const result = await withoutQueryValues(startVideo(member.id, { briefId, size, type }));
  return Response.json(result, { status: result.ok ? 200 : (STATUS[result.error] ?? 400) });
}
