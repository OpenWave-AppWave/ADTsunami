import { mediaFor } from "@/lib/ad-previews";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/** One stored creative image of an ad the team has (feature 008): members only, the stored image type, never sniffed. */
export async function GET(request: Request, { params }: RouteContext<"/api/ads/[id]/media/[position]">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id, position } = await params;
  const image = /^\d{1,2}$/.test(position) ? await withoutQueryValues(mediaFor(id, Number(position))) : null;
  if (!image) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(image.bytes), {
    headers: {
      "Content-Type": image.type,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
