import { CAMPAIGN_STATUSES, type CampaignStatus } from "@/db/schema";

/** Meta's campaign effective_status, or Zernio's platform status, as the app's status; null for anything else. */
export function campaignStatus(value: unknown): CampaignStatus | null {
  if (typeof value !== "string") return null;
  const status = value.trim().toLowerCase();
  return (CAMPAIGN_STATUSES as readonly string[]).includes(status) ? (status as CampaignStatus) : null;
}

const ACCOUNT_STATUS: Record<string, number> = {
  active: 1,
  disabled: 2,
  unsettled: 3,
  pending_risk_review: 7,
  pending_settlement: 8,
  in_grace_period: 9,
  pending_closure: 100,
  closed: 101,
  any_active: 201,
  any_closed: 202,
};

/** Zernio's ad account status (Meta's number, as a number or digits, or its name) as Meta's number; null when unknown. */
export function accountStatus(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  if (/^\d{1,4}$/.test(text)) return Number(text);
  return ACCOUNT_STATUS[text.replace(/[\s-]+/g, "_")] ?? null;
}
