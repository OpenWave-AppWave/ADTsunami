"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { approveProposal, rejectProposal } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
import { decideErasure } from "@/lib/leads";
import { requireMember } from "@/lib/session";

/** Applies one proposal at the lead's version the member saw, or drops it (`version` null); the navigation's count sits in the layout, so everything refreshes. */
export async function decideAction(id: string, version: number | null) {
  const { user } = await requireMember();
  const parsed = z.object({ id: z.uuid(), version: z.number().int().min(1).nullable() }).safeParse({ id, version });
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(parsed.data.version === null ? rejectProposal(user.id, parsed.data.id) : approveProposal(user.id, parsed.data.id, parsed.data.version));
  revalidatePath("/", "layout");
  return result;
}

/** The member's answer about a person erased in another app: erase them here too, or keep them. */
export async function decideErasureAction(id: string, erase: boolean) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(decideErasure(user.id, id, erase === true));
  revalidatePath("/", "layout");
  return result;
}
