import { setUploadReference } from "@/lib/ad-generator/service";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { allow } from "@/lib/rate-limit";
import { readCapped } from "@/lib/read-capped";

// 10 MB image (checked again by setUploadReference) plus room for the multipart framing.
const MAX_BODY = 10 * 1024 * 1024 + 64 * 1024;

/** Uploads a brief's reference image (multipart field `image`); the body is read up to the limit, never further. */
export async function POST(request: Request, { params }: RouteContext<"/api/generator/briefs/[id]/reference">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  // Each upload buffers up to 10 MB: a member's uploads are capped before the body is read.
  if (!allow(`generator-upload:${member.id}`, 30, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  const body = await readCapped(request, MAX_BODY);
  if (body === false) return Response.json({ ok: false, error: "image_too_large" }, { status: 413 });
  let image: FormDataEntryValue | null = null;
  try {
    const form = await new Response(body && new Uint8Array(body), { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
    image = form.get("image");
  } catch {
    image = null;
  }
  if (!(image instanceof File)) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const result = await setUploadReference((await params).id, { bytes: Buffer.from(await image.arrayBuffer()), type: image.type }, member.id);
  return Response.json(result, { status: result.ok ? 200 : result.error === "not_found" ? 404 : result.error === "image_too_large" ? 413 : 400 });
}
