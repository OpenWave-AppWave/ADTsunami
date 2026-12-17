"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { refreshCreativeNow } from "@/lib/ad-previews";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

/** "Refresh preview": reads the ad's creative now (10 per minute per member). */
export async function refreshAdPreviewAction(adId: string) {
  const { user } = await requireMember();
  const parsed = z.string().regex(/^\d{1,32}$/).safeParse(adId);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(refreshCreativeNow(parsed.data, user.id));
  if (result.ok) revalidatePath(`/ads/${parsed.data}`);
  return result;
}
