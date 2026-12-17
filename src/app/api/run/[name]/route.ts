import { unstable_rethrow } from "next/navigation";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { LONG_ACTIONS } from "../registry";

// The same ceiling as Server Action bodies (Next.js default, 1 MB).
const MAX_BODY = 1024 * 1024;

/** Runs one slow Server Action outside the per-tab action queue; arguments arrive as a JSON array. */
export async function POST(request: Request, { params }: RouteContext<"/api/run/[name]">) {
  const { name } = await params;
  // Logged without details: failed runs show up only as "Something went wrong" in the browser.
  if (!(await memberForRequest(request))) {
    // Quoted: the name comes from an unauthenticated URL and must not forge log lines.
    console.warn(`run ${JSON.stringify(name.slice(0, 40))}: no session or foreign origin`);
    return unauthorized();
  }
  if (!Object.hasOwn(LONG_ACTIONS, name)) return Response.json({ ok: false, error: "not_found" }, { status: 404 });
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY) return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  let args: unknown;
  try {
    args = JSON.parse(new TextDecoder().decode(body));
  } catch {
    args = null;
  }
  if (!Array.isArray(args)) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const action = LONG_ACTIONS[name as keyof typeof LONG_ACTIONS] as (...input: unknown[]) => Promise<unknown>;
  try {
    return Response.json(await action(...args));
  } catch (error) {
    // Redirects (an expired session inside the action) are answers, not failures.
    unstable_rethrow(error);
    console.error(`run ${name} failed (${error instanceof Error ? error.name : "unknown"})`);
    throw error;
  }
}
