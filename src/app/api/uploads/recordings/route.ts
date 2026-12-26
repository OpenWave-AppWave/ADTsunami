import { z } from "zod";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { readCapped } from "@/lib/read-capped";
import { startUpload } from "@/lib/recordings";

const input = z.object({ name: z.string().max(1000), size: z.number().int(), type: z.string().max(200) });
const STATUS: Record<string, number> = { not_found: 404, erased: 409, too_large: 413, not_media: 415, disk_full: 507, openrouter_not_configured: 409, invalid: 400 };
const MAX_BODY = 4096;

/** The JSON body, read up to MAX_BODY bytes and never further (the proxy does not cap this route); null otherwise. */
async function readJson(request: Request): Promise<unknown> {
  const body = await readCapped(request, MAX_BODY);
  try {
    return body && JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * Opens a call recording upload for a lead (feature 018): JSON `{ name, size, type }`, answers the recording id and the
 * part size. The parts follow as PUT /api/uploads/recordings/<id>?offset=N. Outside the proxy (it would buffer
 * bodies), so the session and origin are checked here.
 */
export async function POST(request: Request) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  if (!allow(`recording-upload:${member.id}`, 20, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const parsed = input.safeParse(await readJson(request));
  if (!parsed.success) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const leadId = new URL(request.url).searchParams.get("lead") ?? "";
  const result = await withoutQueryValues(startUpload({ leadId, memberId: member.id, fileName: parsed.data.name, size: parsed.data.size, type: parsed.data.type }));
  return Response.json(result, { status: result.ok ? 200 : (STATUS[result.error] ?? 400) });
}
