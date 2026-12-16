import { imageFile } from "@/lib/ad-generator/service";
import { memberForRead, unauthorized } from "@/lib/api-auth";

const TYPES = ["image/jpeg", "image/png", "image/webp"];

/** A stored generated image (SR-003/SR-004): members only, a fixed image type, never sniffed. */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/images/[id]">) {
  if (!(await memberForRead(request))) return unauthorized();
  const file = await imageFile((await params).id);
  if (!file || !TYPES.includes(file.type)) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "Content-Type": file.type,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
}
