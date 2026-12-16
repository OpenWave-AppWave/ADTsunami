import { PREVIEW_FORMATS, type PreviewFormat } from "@/lib/ad-preview";
import { metaPreviewFor } from "@/lib/ad-previews";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";

const PER_MINUTE = 30;

/** Meta's own preview of an ad in one format (feature 008): `{ src }`, Meta's public embed address, or null when there is none. */
export async function GET(request: Request, { params }: RouteContext<"/api/ads/[id]/meta-preview">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  const { id } = await params;
  const format = new URL(request.url).searchParams.get("format") ?? "";
  if (!(PREVIEW_FORMATS as readonly string[]).includes(format)) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  if (!allow(`meta-preview:${member.id}`, PER_MINUTE, 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const result = await withoutQueryValues(metaPreviewFor(id, format as PreviewFormat));
  const headers = { "Cache-Control": "private, no-store" };
  if (!result.ok) return Response.json({ ok: false, error: result.error }, { status: result.error === "not_found" ? 404 : 502, headers });
  return Response.json({ ok: true, src: result.src }, { headers });
}
