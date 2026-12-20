import { asc, count, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { analysisView } from "@/db/schema";
import { viewQuery } from "@/lib/ad-analysis";
import { db } from "@/lib/db";
import { isUniqueViolation, type Result } from "@/lib/team";

// Named analysis views (feature 020, FR-108): saved for the whole team, any member creates, renames and deletes them.
// A view holds the filter query only (SR-102), cleaned on save and validated again on the page that applies it.

export const MAX_VIEWS = 100;
const name = z.string().trim().min(1).max(60);

export type AnalysisView = { id: string; name: string; query: string };

export async function listViews(): Promise<AnalysisView[]> {
  return db.select({ id: analysisView.id, name: analysisView.name, query: analysisView.query }).from(analysisView).orderBy(asc(sql`lower(${analysisView.name})`));
}

/** Saves the query under a new name (unique regardless of case); `today` checks a custom period's dates. */
export async function createView(memberId: string, input: { name: unknown; query: unknown }, today: string): Promise<Result<{ id: string }>> {
  const parsed = z.object({ name, query: z.string().max(2000) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  const [{ views }] = await db.select({ views: count() }).from(analysisView);
  if (views >= MAX_VIEWS) return { ok: false, error: "too_many_views" };
  try {
    const [row] = await db.insert(analysisView).values({ name: parsed.data.name, query: viewQuery(parsed.data.query, today), createdById: memberId }).returning({ id: analysisView.id });
    return { ok: true, id: row.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "view_name_taken" };
    throw error;
  }
}

export async function renameView(input: { id: unknown; name: unknown }): Promise<Result> {
  const parsed = z.object({ id: z.uuid(), name }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  try {
    const rows = await db.update(analysisView).set({ name: parsed.data.name, updatedAt: new Date() }).where(eq(analysisView.id, parsed.data.id)).returning({ id: analysisView.id });
    return rows.length ? { ok: true } : { ok: false, error: "not_found" };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "view_name_taken" };
    throw error;
  }
}

export async function deleteView(id: unknown): Promise<Result> {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return { ok: false, error: "not_found" };
  const rows = await db.delete(analysisView).where(eq(analysisView.id, parsed.data)).returning({ id: analysisView.id });
  return rows.length ? { ok: true } : { ok: false, error: "not_found" };
}
