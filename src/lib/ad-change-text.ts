import type { NumberFormatOptions } from "next-intl";
import type { AdChangeField, AdChangeObject } from "@/db/schema";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";

// Feature 014: how a change to a campaign, ad set or ad reads, in the dialog, the history and the team's email/Slack.

/** next-intl's translator of the `changes` namespace and formatter, as far as the wording needs them. */
export type ChangeT = (key: string, values?: Record<string, string | number>) => string;
export type ChangeFormat = { number: (value: number, options?: NumberFormatOptions) => string };

/** A budget in Meta's offset units (string or bigint) as money in the account currency. */
export function money(format: ChangeFormat, units: string | bigint, currency: string) {
  return format.number(Number(metaAmountToMajor(BigInt(units), currency)), { style: "currency", currency });
}

/** The budget a campaign holds as we store it (major units, `numeric`), as the change controls take it; null when none. */
export function heldBudget(daily: string | null, lifetime: string | null, currency: string): { field: "daily_budget" | "lifetime_budget"; units: string } | null {
  const [field, value] = daily ? (["daily_budget", daily] as const) : lifetime ? (["lifetime_budget", lifetime] as const) : [null, null];
  const units = value && majorToMetaAmount(value.replace(/\.0+$/, ""), currency);
  return field && units ? { field, units: units.toString() } : null;
}

/** One side of a change as members read it: the status name or the budget as money. */
export function changeValue(t: ChangeT, format: ChangeFormat, field: AdChangeField, value: string, currency: string | null) {
  return field === "status" ? t(`values.${value === "active" ? "active" : value === "paused" ? "paused" : "other"}`) : money(format, value, currency ?? "USD");
}

/**
 * A budget change bigger than this needs the object's name typed to confirm: more than 50 % up, or less than half.
 * Offset units, so no rounding.
 */
export function needsNameConfirmation(before: bigint, after: bigint) {
  return after * BigInt(2) > before * BigInt(3) || after * BigInt(2) < before;
}

/** Whether a typed name confirms the object's name (spaces and letter case aside). */
export function sameName(typed: string | undefined, name: string) {
  const plain = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  return plain(typed ?? "") === plain(name);
}

export type EffectInput = {
  type: AdChangeObject;
  field: AdChangeField;
  before: string;
  after: string;
  currency: string;
  /** Spent today so far (major units, from the last sync). */
  spendToday: number;
  /** A lifetime budget's remainder before the change (offset units), when Meta reports it. */
  budgetRemaining: string | null;
};

/**
 * What a change does, in words: pausing stops the ads (with today's spend so far); resuming starts them again; a budget
 * change says the old and new amount, the change in %, and the spend it implies (per day for a daily budget, what is
 * left to spend for a lifetime one).
 */
export function changeEffect(t: ChangeT, format: ChangeFormat, c: EffectInput): string {
  const spend = format.number(c.spendToday, { style: "currency", currency: c.currency });
  if (c.field === "status") return t(c.after === "paused" ? "effect.pause" : "effect.resume", { type: c.type, spend });
  const before = BigInt(c.before);
  const after = BigInt(c.after);
  const change = format.number(Number(after - before) / Number(before), { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const values = { before: money(format, before, c.currency), after: money(format, after, c.currency), change };
  if (c.field === "daily_budget") return `${t("effect.daily", values)} ${t("effect.dailySpend", { amount: values.after })}`;
  const remaining = c.budgetRemaining === null ? null : BigInt(c.budgetRemaining) + after - before;
  const left = remaining === null ? "" : ` ${t("effect.lifetimeLeft", { amount: money(format, remaining > BigInt(0) ? remaining : BigInt(0), c.currency) })}`;
  return `${t("effect.lifetime", values)}${left}`;
}
