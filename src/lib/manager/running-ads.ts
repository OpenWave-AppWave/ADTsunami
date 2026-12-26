import { and, eq, inArray, sql } from "drizzle-orm";
import { type AdObject, adChange } from "@/db/schema";
import { MAY_HAVE_LANDED, reachable, readTree } from "@/lib/ad-changes";
import { db } from "@/lib/db";
import { type Snapshot, stillCovered } from "@/lib/manager/engine";

/**
 * Why autopilot leaves an object to a member by the ads that can be shown now, read live: an ad that is its ad set's last
 * one (`last_ad`), a budget nothing runs on any more (`no_running_ad`); `ads_unread` when nobody could tell,
 * `provider_limit` when Meta or Zernio asks to wait. Meta's
 * delivery decides: an ad that is rejected, in review or paused above it is not shown, whatever its own switch says,
 * and neither is one whose ad set has ended. `covered`: a cut whose saving is there already, because what covers it is not
 * shown any more, whoever paused it.
 */
export async function adsProblem(type: AdObject, id: string, cut?: Snapshot): Promise<string | null> {
  const reached = await reachable({ type, id });
  if ("error" in reached) return "ads_unread";
  const { found, source } = reached;
  if (type === "ad" && !found.adsetId) return "ads_unread";
  const tree = await readTree(source, type === "ad" ? { type: "adset", id: found.adsetId as string } : { type, id });
  if (!tree.ok) return tree.error.kind === "rate_limited" ? "provider_limit" : "ads_unread";
  if (tree.value.accountId && tree.value.accountId !== found.adAccountId) return "ads_unread";
  const others = tree.value.ads.filter((a) => a.id !== id && !a.ended);
  // Paused a moment ago, or on its way, by this run or anybody: Meta may still answer the old state.
  const pausing = others.length
    ? await db
        .select({ id: adChange.objectId })
        .from(adChange)
        .where(and(inArray(adChange.objectId, others.map((a) => a.id)), eq(adChange.field, "status"), eq(adChange.after, "paused"), MAY_HAVE_LANDED, sql`${adChange.requestedAt} > now() - interval '10 minutes'`))
    : [];
  const rest = others.filter((a) => !pausing.some((p) => p.id === a.id));
  const shown = rest.filter((a) => a.delivery?.toUpperCase() === "ACTIVE");
  const off = cut?.covered?.by.filter((o) => !shown.some((a) => a.id === o.id || a.adsetId === o.id)) ?? [];
  if (cut && stillCovered(cut, new Set(off.map((o) => o.id)))) return "covered";
  if (shown.length) return null;
  if (tree.value.more || rest.some((a) => a.delivery === null)) return "ads_unread";
  return type === "ad" ? "last_ad" : "no_running_ad";
}
