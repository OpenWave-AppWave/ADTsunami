import { z } from "zod";
import { breakdownFor } from "@/lib/ad-breakdowns";
import { BREAKDOWN_LEVELS } from "@/lib/ads-types";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { DIMENSIONS } from "@/lib/meta-insights";

const id = z.string().regex(/^\d{1,32}$/);
const query = z.object({
  account: id,
  level: z.enum(BREAKDOWN_LEVELS),
  object: id.optional(),
  dimension: z.enum(DIMENSIONS),
  since: z.iso.date(),
  until: z.iso.date(),
});

const STATUS = { not_found: 404, invalid: 400, rate_limited: 429, not_available: 422, meta_unavailable: 502 } as const;

/** A breakdown by placement, age or gender (feature 020), read when a member asks: `{ segments, resultType, fetchedAt }`. */
export async function GET(request: Request) {
  const member = await memberForRead(request);
  if (!member) return unauthorized();
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const { account, level, object, dimension, since, until } = parsed.data;
  const result = await withoutQueryValues(breakdownFor(member.id, { adAccountId: account, level, objectId: object ?? null, dimension, since, until }));
  const headers = { "Cache-Control": "private, no-store" };
  if (!result.ok) return Response.json(result, { status: STATUS[result.error], headers });
  return Response.json({ ok: true, ...result.breakdown, fetchedAt: result.fetchedAt.toISOString() }, { headers });
}
