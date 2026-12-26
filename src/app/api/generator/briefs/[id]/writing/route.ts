import { writingOf } from "@/lib/ad-generator/writing";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** What the AI is writing for an ad, how far it is, and the offer as it is kept now; the ad's first two steps ask while they are open. */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/briefs/[id]/writing">) {
  if (!(await memberForRead(request))) return unauthorized();
  const writing = await withoutQueryValues(writingOf((await params).id));
  if (!writing) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  return Response.json(writing, { headers: { "Cache-Control": "no-store" } });
}
