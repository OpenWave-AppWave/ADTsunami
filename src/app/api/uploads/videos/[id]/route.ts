import { appendVideo, cancelVideo, retryVideo } from "@/lib/ad-videos";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

const STATUS: Record<string, number> = { not_found: 404, busy: 409, offset_mismatch: 409, too_large: 413, disk_full: 507 };

/** One part of a video's upload at `offset`, streamed to disk (see ../route.ts); the last one hands it to the worker. */
export async function PUT(request: Request, { params }: RouteContext<"/api/uploads/videos/[id]">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const offset = Number(new URL(request.url).searchParams.get("offset"));
  const result = await withoutQueryValues(appendVideo((await params).id, member.id, offset, request.body));
  return Response.json(result, { status: result.ok ? 200 : (STATUS[result.error] ?? 400) });
}

/** Checks a refused video again after the server could not. */
export async function POST(request: Request, { params }: RouteContext<"/api/uploads/videos/[id]">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const result = await withoutQueryValues(retryVideo((await params).id));
  return Response.json(result, { status: result.ok ? 200 : 404 });
}

/** Takes back the member's own upload on the way, or removes a refused video. */
export async function DELETE(request: Request, { params }: RouteContext<"/api/uploads/videos/[id]">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const result = await withoutQueryValues(cancelVideo((await params).id, member.id));
  return Response.json(result, { status: result.ok ? 200 : 404 });
}
