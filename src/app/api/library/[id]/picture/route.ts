import { pictureOf } from "@/lib/ad-library";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** The small picture of another advertiser's ad (feature 031): members only, always our own JPEG, never Meta's address. */
export async function GET(request: Request, { params }: RouteContext<"/api/library/[id]/picture">) {
  if (!(await memberForRead(request))) return unauthorized();
  const picture = await withoutQueryValues(pictureOf((await params).id));
  if (!picture) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(picture), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}
