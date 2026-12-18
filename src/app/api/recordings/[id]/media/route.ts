import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { readRange, recordingFile } from "@/lib/recordings";

// A playing recording asks for many byte ranges while seeking.
const PER_MINUTE = 300;

/** A call recording's original (feature 018), with HTTP byte ranges (206) for seeking; members only. */
export async function GET(request: Request, { params }: RouteContext<"/api/recordings/[id]/media">) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  if (!allow(`recording-media:${member.id}`, PER_MINUTE, 60_000)) return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
  const file = await withoutQueryValues(recordingFile((await params).id));
  if (!file) return new Response(null, { status: 404 });
  const name = file.fileName.replace(/[^\p{L}\p{N} ._()-]/gu, "_");
  const headers = new Headers({
    "Content-Type": file.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
  });
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range")?.trim() ?? "");
  if (!range || (!range[1] && !range[2])) {
    headers.set("Content-Length", String(file.size));
    return new Response(readRange(file.path, 0, file.size - 1), { status: 200, headers });
  }
  // "bytes=-N" asks for the last N bytes.
  const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
  if (start >= file.size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${file.size}` } });
  headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(readRange(file.path, start, end), { status: 206, headers });
}
