import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { appendChunk } from "@/lib/recordings";

const STATUS: Record<string, number> = { not_found: 404, busy: 409, offset_mismatch: 409, too_large: 413, not_media: 415, disk_full: 507, upload_interrupted: 400, invalid: 400 };

/** One part of a recording upload at `offset`, streamed to disk (see ../route.ts); the last part queues the transcription. */
export async function PUT(request: Request, { params }: RouteContext<"/api/uploads/recordings/[id]">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const offset = Number(new URL(request.url).searchParams.get("offset"));
  const result = await withoutQueryValues(appendChunk((await params).id, member.id, offset, request.body));
  return Response.json(result, { status: result.ok ? 200 : (STATUS[result.error] ?? 400) });
}
