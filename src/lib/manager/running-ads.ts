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
 * shown any more, whoever paused it; else `tell` gets the names of what still is, for the reason members read.
 */
export async function adsProblem(type: AdObject, id: string, cut?: Snapshot, tell?: (waiting: string[]) => Promise<unknown>): Promise<string | null> {
  const reached = await reachable({ type, id });
  if ("error" in reached) return "ads_unread";
  const { found, source } = reached;
  const by = cut?.covered?.by ?? [];
  if (type === "ad" && !found.adsetId) return "ads_unread";
  const tree = await readTree(source, type === "ad" ? { type: "adset", id: found.adsetId as string } : { type, id });
  if (!tree.ok) return tree.error.kind === "rate_limited" ? "provider_limit" : "ads_unread";
  if (tree.value.accountId && tree.value.accountId !== found.adAccountId) return "ads_unread";
  const others = tree.value.ads.filter((a) => a.id !== id && !a.ended);
  // Paused a moment ago, or on its way, by this run or anybody: Meta may still answer the old state.
  const asked = [...others, ...by].map((o) => o.id);
  const pausing = asked.length
    ? await db
        .select({ id: adChange.objectId })
        .from(adChange)
        .where(and(inArray(adChange.objectId, asked), eq(adChange.field, "status"), eq(adChange.after, "paused"), MAY_HAVE_LANDED, sql`${adChange.requestedAt} > now() - interval '10 minutes'`))
    : [];
  const rest = others.filter((a) => !pausing.some((p) => p.id === a.id));
  const shown = rest.filter((a) => a.delivery?.toUpperCase() === "ACTIVE");
  // On a list that goes on, only what is really seen off is off: an ad itself, an ad set by what its ads say of it.
  const seenOff = (o: string) => tree.value.ads.some((a) => (a.id === o && (a.ended || (a.delivery !== null && a.delivery.toUpperCase() !== "ACTIVE"))) || (a.adsetId === o && (a.ended || a.delivery?.toUpperCase() === "ADSET_PAUSED")));
  const off = new Set(by.map((o) => o.id).filter((o) => pausing.some((p) => p.id === o) || (tree.value.more ? seenOff(o) : !shown.some((a) => a.id === o || a.adsetId === o))));
  if (cut && stillCovered(cut, off)) return "covered";
  if (by.length) await tell?.(by.filter((o) => !off.has(o.id)).map((o) => o.name));
  if (shown.length) return null;
  if (tree.value.more || rest.some((a) => a.delivery === null)) return "ads_unread";
  return type === "ad" ? "last_ad" : "no_running_ad";
}
