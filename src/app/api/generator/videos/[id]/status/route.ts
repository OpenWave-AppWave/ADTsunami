import { videoState } from "@/lib/ad-videos";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** Where a member's own video stands: being checked, ready with its poster and length, or refused and why. */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/videos/[id]/status">) {
  if (!(await memberForRead(request))) return unauthorized();
  const state = await withoutQueryValues(videoState((await params).id));
  if (!state) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  return Response.json(state, { headers: { "Cache-Control": "no-store" } });
}
