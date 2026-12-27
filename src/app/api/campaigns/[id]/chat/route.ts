import { memberForRead, unauthorized } from "@/lib/api-auth";
import { chatOf } from "@/lib/campaign-chat/chat";
import { withoutQueryValues } from "@/lib/db";

/** The conversations about a campaign (feature 033) and the questions of the one in `?chat=`; the open panel asks twice a second while an answer is written. */
export async function GET(request: Request, { params }: RouteContext<"/api/campaigns/[id]/chat">) {
  if (!(await memberForRead(request))) return unauthorized();
  const view = await withoutQueryValues(chatOf((await params).id, new URL(request.url).searchParams.get("chat")));
  if (!view) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  return Response.json(view, { headers: { "Cache-Control": "no-store" } });
}
