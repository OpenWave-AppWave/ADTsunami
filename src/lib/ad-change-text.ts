import type { NumberFormatOptions } from "next-intl";
import type { AdChangeField, AdObject } from "@/db/schema";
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

/** One budget in offset units; `left`: what of a lifetime budget is still to spend. */
export type HeldBudget = { id: string; daily: string | null; lifetime: string | null; left: string | null };
/**
 * What an object may spend once it runs: the budgets that apply to it, read live, and who holds them (`adsets`: the
 * switched-on ad sets of a campaign without a budget of its own). A budget has its holder's id, as several objects may share it.
 */
export type Spending = { from: "campaign" | "adset" | "adsets"; budgets: HeldBudget[] };

const total = (amounts: (string | null)[]) => amounts.reduce((sum, units) => sum + BigInt(units ?? 0), BigInt(0));
/** Budgets together: "PLN 50.00 a day", "PLN 1,000.00 in total (PLN 20.00 left)", or both. */
function budgetsInWords(t: ChangeT, format: ChangeFormat, budgets: HeldBudget[], currency: string) {
  const daily = budgets.some((b) => b.daily !== null) && t("spends.daily", { amount: money(format, total(budgets.map((b) => b.daily)), currency) });
  const lifetime =
    budgets.some((b) => b.lifetime !== null) &&
    t("spends.lifetime", { amount: money(format, total(budgets.map((b) => b.lifetime)), currency), left: money(format, total(budgets.map((b) => b.left)), currency) });
  return daily && lifetime ? t("spends.both", { daily, lifetime }) : daily || lifetime || "";
}

/** What resuming an object may spend, as a sentence; `null`: nobody could tell. */
export function spendingText(t: ChangeT, format: ChangeFormat, type: AdObject, spends: Spending | null, currency: string): string {
  if (!spends) return t("spends.unknown");
  const { from, budgets } = spends;
  if (!budgets.length) return t("spends.none");
  const budget = budgetsInWords(t, format, budgets, currency);
  if (from === "adsets") return t("spends.adsets", { count: budgets.length, budget });
  return t(from === type ? "spends.own" : from === "adset" ? "spends.ofAdset" : "spends.ofCampaign", { type, budget });
}

/** What resuming several objects may spend together: a budget they share counts once, and those nobody could tell are named. */
export function spendingTotal(t: ChangeT, format: ChangeFormat, all: (Spending | null)[], currency: string): string {
  const budgets = [...new Map(all.flatMap((s) => s?.budgets ?? []).map((b) => [b.id, b])).values()];
  const unknown = all.filter((s) => s === null).length;
  return [budgets.length > 0 && t("spends.total", { budget: budgetsInWords(t, format, budgets, currency) }), unknown > 0 && t("spends.uncounted", { count: unknown })].filter(Boolean).join(" ");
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
  type: AdObject;
  field: AdChangeField;
  before: string;
  after: string;
  currency: string;
  /** Spent today so far (major units, from the last sync). */
  spendToday: number;
  /** A lifetime budget's remainder before the change (offset units), when Meta reports it. */
  budgetRemaining: string | null;
  /** What it may spend once resumed; null: nobody could tell. */
  spends: Spending | null;
};

/**
 * What a change does, in words: pausing stops the ads (with today's spend so far); resuming starts them again, with the budget they may spend; a budget
 * change says the old and new amount, the change in %, and the spend it implies (per day for a daily budget, what is
 * left to spend for a lifetime one).
 */
export function changeEffect(t: ChangeT, format: ChangeFormat, c: EffectInput): string {
  const spend = format.number(c.spendToday, { style: "currency", currency: c.currency });
  if (c.field === "status") {
    if (c.after === "paused") return t("effect.pause", { type: c.type, spend });
    return `${t("effect.resume", { type: c.type, spend })} ${spendingText(t, format, c.type, c.spends, c.currency)}`;
  }
  const before = BigInt(c.before);
  const after = BigInt(c.after);
  const change = format.number(Number(after - before) / Number(before), { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const values = { before: money(format, before, c.currency), after: money(format, after, c.currency), change };
  if (c.field === "daily_budget") return `${t("effect.daily", values)} ${t("effect.dailySpend", { amount: values.after })}`;
  const remaining = c.budgetRemaining === null ? null : BigInt(c.budgetRemaining) + after - before;
  const left = remaining === null ? "" : ` ${t("effect.lifetimeLeft", { amount: money(format, remaining > BigInt(0) ? remaining : BigInt(0), c.currency) })}`;
  return `${t("effect.lifetime", values)}${left}`;
}
