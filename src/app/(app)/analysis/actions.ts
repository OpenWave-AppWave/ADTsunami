"use server";

import { revalidatePath } from "next/cache";
import { createView, deleteView, renameView } from "@/lib/analysis-views";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

/** Saves the analysis filters under a name for the whole team (feature 020). */
export async function createViewAction(name: string, query: string) {
  const { user } = await requireMember();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date());
  const result = await withoutQueryValues(createView(user.id, { name, query }, today));
  if (result.ok) revalidatePath("/analysis/details");
  return result;
}

export async function renameViewAction(id: string, name: string) {
  await requireMember();
  const result = await withoutQueryValues(renameView({ id, name }));
  if (result.ok) revalidatePath("/analysis/details");
  return result;
}

export async function deleteViewAction(id: string) {
  await requireMember();
  const result = await withoutQueryValues(deleteView(id));
  if (result.ok) revalidatePath("/analysis/details");
  return result;
}
