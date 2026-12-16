import { videoUrlFor } from "@/lib/ad-previews";
import { openVideo } from "@/lib/ads-http";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";

/**
 * An ad's video streamed through ADTsunami (feature 008): a fresh source address from Meta or Zernio, bytes passed
 * through with the member's byte range (206), never stored, no cookies or tokens sent to the video host.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/ads/[id]/video">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const source = await withoutQueryValues(videoUrlFor(id));
  const video = source ? await openVideo(source, request.headers.get("range")) : null;
  if (!video) return new Response(null, { status: 404 });
  const headers = new Headers(video.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "default-src 'none'");
  if (!headers.has("accept-ranges")) headers.set("Accept-Ranges", "bytes");
  return new Response(video.body, { status: video.status, headers });
}
