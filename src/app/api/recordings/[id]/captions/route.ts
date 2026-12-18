import { getTranslations } from "next-intl/server";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { recordingCaptions } from "@/lib/recordings";

/** Captions (WebVTT) for a video recording's player, from its transcript; members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/recordings/[id]/captions">) {
  if (!(await memberForRead(request))) return unauthorized();
  const t = await getTranslations("leads.detail.recordings");
  const vtt = await withoutQueryValues(recordingCaptions((await params).id, (n) => t("speaker", { n })));
  if (!vtt) return new Response(null, { status: 404 });
  return new Response(vtt, { headers: { "Content-Type": "text/vtt; charset=utf-8", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
}
