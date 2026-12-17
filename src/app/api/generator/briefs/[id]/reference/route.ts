import { setUploadReference } from "@/lib/ad-generator/service";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { allow } from "@/lib/rate-limit";

// 10 MB image (checked again by setUploadReference) plus room for the multipart framing.
const MAX_BODY = 10 * 1024 * 1024 + 64 * 1024;
const tooLarge = () => Response.json({ ok: false, error: "image_too_large" }, { status: 413 });

/** Uploads a brief's reference image (multipart field `image`); the body is read up to the limit, never further. */
export async function POST(request: Request, { params }: RouteContext<"/api/generator/briefs/[id]/reference">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  // Each upload buffers up to 10 MB: a member's uploads are capped before the body is read.
  if (!allow(`generator-upload:${member.id}`, 30, 60 * 60_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY || !request.body) return tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return tooLarge();
    }
    chunks.push(chunk.value);
  }
  let image: FormDataEntryValue | null = null;
  try {
    const form = await new Response(Buffer.concat(chunks), { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
    image = form.get("image");
  } catch {
    image = null;
  }
  if (!(image instanceof File)) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const result = await setUploadReference((await params).id, { bytes: Buffer.from(await image.arrayBuffer()), type: image.type }, member.id);
  return Response.json(result, { status: result.ok ? 200 : result.error === "not_found" ? 404 : result.error === "image_too_large" ? 413 : 400 });
}
