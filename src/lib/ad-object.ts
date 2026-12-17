import { z } from "zod";
import { toStorable } from "@/lib/storable";

/**
 * A campaign, ad set or ad as Meta has it now (feature 014), read natively or through Zernio's live read of Meta
 * fields. `status`: its own switch (`active`, `paused`, or `other` for archived and deleted); `delivery`: Meta's
 * effective_status. Budgets in Meta's offset units of the account currency, null when the object holds none.
 */
export type LiveObject = {
  id: string;
  name: string | null;
  accountId: string | null;
  campaignId: string | null;
  status: "active" | "paused" | "other";
  delivery: string | null;
  dailyBudget: bigint | null;
  lifetimeBudget: bigint | null;
  budgetRemaining: bigint | null;
  adsets: LiveObject[];
};

const ID = z.string().regex(/^\d{1,32}$/);
const amount = z.union([z.string().regex(/^\d{1,18}$/), z.number().int().nonnegative().max(1e17)]).optional();
const node = z.object({
  id: ID,
  name: z.string().optional(),
  account_id: ID.optional(),
  campaign_id: ID.optional(),
  status: z.string().max(50).optional(),
  effective_status: z.string().max(50).optional(),
  daily_budget: amount,
  lifetime_budget: amount,
  budget_remaining: amount,
});
const object = node.extend({ adsets: z.object({ data: z.array(node).max(500) }).optional() });

// Meta answers "0" for a budget the object does not hold (it lives one level up or down).
const units = (value: string | number | undefined) => (value === undefined || BigInt(value) === BigInt(0) ? null : BigInt(value));

/** Meta's own switch (`status`, or Zernio's configured status) as active, paused or other. */
export function switchState(value: unknown): LiveObject["status"] {
  const status = typeof value === "string" ? value.trim().toUpperCase() : "";
  return status === "ACTIVE" ? "active" : status === "PAUSED" ? "paused" : "other";
}

function toLive(n: z.infer<typeof node>, adsets: LiveObject[] = []): LiveObject {
  const lifetime = units(n.lifetime_budget);
  return {
    id: n.id,
    name: n.name ? toStorable(n.name) : null,
    accountId: n.account_id ?? null,
    campaignId: n.campaign_id ?? null,
    status: switchState(n.status),
    delivery: n.effective_status ?? null,
    dailyBudget: units(n.daily_budget),
    lifetimeBudget: lifetime,
    budgetRemaining: lifetime === null ? null : (units(n.budget_remaining) ?? BigInt(0)),
    adsets,
  };
}

/** A Graph object read with CAMPAIGN_FIELDS, ADSET_FIELDS or AD_STATUS_FIELDS, or null when it is not in that shape. */
export function parseLiveObject(body: unknown): LiveObject | null {
  const parsed = object.safeParse(body);
  if (!parsed.success) return null;
  return toLive(parsed.data, (parsed.data.adsets?.data ?? []).map((a) => toLive({ ...a, account_id: a.account_id ?? parsed.data.account_id, campaign_id: parsed.data.id })));
}
