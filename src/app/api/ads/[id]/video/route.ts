import { videoUrlFor } from "@/lib/ad-previews";
import { openVideo } from "@/lib/ads-http";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";

// A playing video asks for many byte ranges; this is far above that and still caps calls made with the team's token.
const PER_MINUTE = 120;

/**
 * An ad's video streamed through ADTsunami (feature 008): a fresh source address from Meta or Zernio, bytes passed
 * through with the member's byte range (206), never stored, no cookies or tokens sent to the video host.
 */
export async function GET(request: Request, { params }: RouteContext<"/api/ads/[id]/video">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`ad-video:${member.id}`, PER_MINUTE, 60_000)) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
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
