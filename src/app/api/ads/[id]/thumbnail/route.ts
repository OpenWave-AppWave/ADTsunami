import { eq } from "drizzle-orm";
import { ad } from "@/db/schema";
import { isThumbnailType } from "@/lib/ads-http";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { db } from "@/lib/db";

/** An ad's stored creative thumbnail (FR-004, SR-005): members only, a fixed image type, never sniffed. */
export async function GET(request: Request, { params }: RouteContext<"/api/ads/[id]/thumbnail">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const [row] = /^\d{1,32}$/.test(id) ? await db.select({ bytes: ad.thumbnail, type: ad.thumbnailType }).from(ad).where(eq(ad.id, id)) : [];
  if (!row?.bytes || !isThumbnailType(row.type)) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(row.bytes), {
    headers: {
      "Content-Type": row.type,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
