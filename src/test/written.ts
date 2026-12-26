import { eq } from "drizzle-orm";
import { adWriting, type WritingKind } from "@/db/schema";
import { runWriting, startWriting, type WritingDeps } from "@/lib/ad-generator/writing";
import { db } from "@/lib/db";
import type { Result } from "@/lib/team";

/** Asks for texts or details and does the worker's part at once; answers the version it made, or why there is none. */
export async function writeNow(briefId: string, memberId: string, { kind = "texts", hint, ...deps }: WritingDeps & { kind?: WritingKind; hint?: string } = {}): Promise<Result<{ versionId: string }>> {
  const started = await startWriting(briefId, kind, memberId, async () => true, { hint }, async () => {});
  if (!started.ok) return started;
  if (!started.id) throw new Error("nothing started");
  await runWriting(started.id, { saveMs: 5, ...deps });
  const [run] = await db.select().from(adWriting).where(eq(adWriting.id, started.id));
  return run?.state === "done" ? { ok: true, versionId: run.versionId ?? "" } : { ok: false, error: run?.error ?? "gone" };
}
