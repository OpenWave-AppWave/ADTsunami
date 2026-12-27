import { oneAd } from "@/lib/ad-generator/one-ad";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** An ad filled on one screen as it is kept now, with what the AI writes and draws for it (`OneAd`); its page asks while it is open. */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/briefs/[id]/one-ad">) {
  if (!(await memberForRead(request))) return unauthorized();
  const found = await withoutQueryValues(oneAd((await params).id));
  if (!found) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  return Response.json(found.ad, { headers: { "Cache-Control": "no-store" } });
}
