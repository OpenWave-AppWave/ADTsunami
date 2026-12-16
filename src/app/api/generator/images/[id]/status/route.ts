import { refreshImage } from "@/lib/ad-generator/service";
import { memberForRead, unauthorized } from "@/lib/api-auth";

/** The image's status, checked at Runware when pending (throttled per image). */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/images/[id]/status">) {
  if (!(await memberForRead(request))) return unauthorized();
  const state = await refreshImage((await params).id);
  if (!state) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  return Response.json(state, { headers: { "Cache-Control": "no-store" } });
}
