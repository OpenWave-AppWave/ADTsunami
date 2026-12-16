import { exportMarkdown } from "@/lib/ad-generator/service";
import { memberForRead, unauthorized } from "@/lib/api-auth";

/** Every text of a copy version as a Markdown download (FR-007). */
export async function GET(request: Request, { params }: RouteContext<"/api/generator/versions/[id]/export">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const markdown = await exportMarkdown(id);
  if (markdown === null) return new Response(null, { status: 404 });
  return new Response(markdown, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": `attachment; filename="ad-copy-${id.slice(0, 8)}.md"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
