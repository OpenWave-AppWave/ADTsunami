import { MAX_PHOTO } from "@/lib/ad-generator/constants";
import { photoPlace, storePhoto } from "@/lib/ad-generator/service";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { readCapped } from "@/lib/read-capped";

const STATUS: Record<string, number> = { not_found: 404, photo_too_large: 413, photo_invalid: 415, photo_too_small: 422 };
const refused = (error: string) => Response.json({ ok: false, error }, { status: STATUS[error] ?? 400 });

/**
 * A member's own photo for an ad (feature 022): the file is the body, `?versionId=…&adIndex=…` names the generated ad it
 * is for. Outside the proxy (it would buffer bodies), so the session and origin are checked here.
 */
export async function POST(request: Request) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  if (!allow(`photo-upload:${member.id}`, 30, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const query = new URL(request.url).searchParams;
  const place = query.has("versionId") ? photoPlace.safeParse({ versionId: query.get("versionId"), adIndex: Number(query.get("adIndex")) }) : null;
  if (place && !place.success) return refused("invalid");
  const bytes = await readCapped(request, MAX_PHOTO);
  if (!bytes) return refused(bytes === false ? "photo_too_large" : "invalid");
  const result = await withoutQueryValues(storePhoto(member.id, bytes, place && place.data));
  return result.ok ? Response.json(result) : refused(result.error);
}
