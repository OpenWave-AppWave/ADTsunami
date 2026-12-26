import type { NumberFormatOptions } from "next-intl";
import type { AdChangeField, AdObject } from "@/db/schema";
import { plainMarks } from "@/lib/fold";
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

/** Codes of an `ad_change` row that say nobody knows whether the change was made: for the history, the team's message and the sync. */
export const UNKNOWN_OUTCOMES = ["change_unknown", "interrupted", "copy_unknown", "copy_lost", "copy_running", "form_unknown", "outcome_unknown"] as const;
export const isUnknown = (code: string | null | undefined): code is (typeof UNKNOWN_OUTCOMES)[number] => (UNKNOWN_OUTCOMES as readonly (string | null | undefined)[]).includes(code);
/** The code of a write that was not sent: the access of the member who had confirmed it ended while it waited. */
export const ACCESS_ENDED = "access_ended";
/** Codes of a failed change the team is told about: something may be different, or not be done that somebody confirmed. */
export const TOLD = ["edit_not_kept", "copy_incomplete", ACCESS_ENDED, ...UNKNOWN_OUTCOMES] as const;
export const isTold = (code: string | null | undefined): code is (typeof TOLD)[number] => (TOLD as readonly (string | null | undefined)[]).includes(code);
/** Limits that last longer than a minute: the member's own (20 changes in 10 minutes), and Meta's or Zernio's. Whatever is asked next is refused too. */
export const LIMITS: string[] = ["change_limit", "provider_limit"];
/** What ends a bulk change: after one of these nothing more is asked for, and the rest stays as it was. */
export const ENDS_BULK: string[] = [...LIMITS, "unauthorized"];
/** How the history names a change's state: one whose outcome nobody knows is stored as `failed`, but it may have been made. */
export const shownState = ({ state, errorCode }: { state: "pending" | "applied" | "failed"; errorCode: string | null }) =>
  state === "failed" && isUnknown(errorCode) ? ("unknown" as const) : state;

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
export type Spending = { from: "campaign" | "adset" | "adsets"; budgets: HeldBudget[]; heldBy: Hold[] };
/** Why an object that is switched on would still not run: its campaign or ad set is off, its ad set has ended, no ad set of the campaign can run, Meta rejected the ad or still reviews it. */
export type Hold = "campaign" | "adset" | "ended" | "adsets" | "rejected" | "in_review";

const total = (amounts: (string | null)[]) => amounts.reduce((sum, units) => sum + BigInt(units ?? 0), BigInt(0));
/** Budgets together: "PLN 50.00 a day", "PLN 1,000.00 in total (PLN 20.00 left)", or both. */
export function budgetsInWords(t: ChangeT, format: ChangeFormat, budgets: HeldBudget[], currency: string) {
  const daily = budgets.some((b) => b.daily !== null) && t("spends.daily", { amount: money(format, total(budgets.map((b) => b.daily)), currency) });
  const lifetime =
    budgets.some((b) => b.lifetime !== null) &&
    t("spends.lifetime", { amount: money(format, total(budgets.map((b) => b.lifetime)), currency), left: money(format, total(budgets.map((b) => b.left)), currency) });
  return daily && lifetime ? t("spends.both", { daily, lifetime }) : daily || lifetime || "";
}

/** Whether what an object may spend is no longer what a member was shown: other budgets, or more left of a lifetime one. What was spent since changes nothing. */
export function spendingMoved(shown: Spending, now: Spending): boolean {
  const before = new Map(shown.budgets.map((b) => [b.id, b]));
  return (
    shown.from !== now.from ||
    before.size !== now.budgets.length ||
    // It would run at once now, which nobody was told. (A dialog open during the update that brought `heldBy` recorded none.)
    (now.heldBy.length === 0 && Boolean(shown.heldBy?.length)) ||
    now.budgets.some((b) => {
      const was = before.get(b.id);
      return !was || was.daily !== b.daily || was.lifetime !== b.lifetime || BigInt(b.left ?? 0) > BigInt(was.left ?? 0);
    })
  );
}

/** Why a dialog has nothing to confirm (its text's key in `changes.dialog`), or null; `currency`: the one of the page that opened it. */
export function nothingToConfirm(
  mode: "status" | "budget",
  intent: "active" | "paused",
  preview: { status: string; dailyBudget: string | null; lifetimeBudget: string | null; currency: string },
  currency: string,
): "notChangeable" | "alreadyPaused" | "alreadyActive" | "noBudget" | "currencyChanged" | null {
  if (mode === "status") return preview.status === "other" ? "notChangeable" : preview.status !== intent ? null : intent === "paused" ? "alreadyPaused" : "alreadyActive";
  // The page's own amounts, and one proposed on it, are in a currency the account no longer has.
  if (preview.currency !== currency) return "currencyChanged";
  return preview.dailyBudget === null && preview.lifetimeBudget === null ? "noBudget" : null;
}

/** Why an object will not run yet although it is switched on, as a sentence; empty when it will. */
export const heldText = (t: ChangeT, { heldBy }: Pick<Spending, "heldBy">) => (heldBy.length ? t("spends.held", { why: heldBy.map((hold) => t(`spends.why.${hold}`)).join(", ") }) : "");

/** What resuming an object may spend, and what still holds it back, in sentences. */
export function spendingText(t: ChangeT, format: ChangeFormat, type: AdObject, spends: Spending, currency: string): string {
  const { from, budgets } = spends;
  if (!budgets.length) return t("spends.none");
  const budget = budgetsInWords(t, format, budgets, currency);
  const may = from === "adsets" ? t("spends.adsets", { count: budgets.length, budget }) : t(from === type ? "spends.own" : from === "adset" ? "spends.ofAdset" : "spends.ofCampaign", { type, budget });
  return [heldText(t, spends), may].filter(Boolean).join(" ");
}

/** What resuming several objects may spend together: a budget they share counts once. */
export function spendingTotal(t: ChangeT, format: ChangeFormat, all: Spending[], currency: string): string {
  const budgets = [...new Map(all.flatMap((s) => s.budgets).map((b) => [b.id, b])).values()];
  return budgets.length ? t("spends.total", { budget: budgetsInWords(t, format, budgets, currency) }) : "";
}

/**
 * A budget change bigger than this needs the object's name typed to confirm: more than 50 % up, or less than half.
 * Offset units, so no rounding.
 */
export function needsNameConfirmation(before: bigint, after: bigint) {
  return after * BigInt(2) > before * BigInt(3) || after * BigInt(2) < before;
}

const typedAs = (value: string) => plainMarks(value).trim().replace(/\s+/g, " ").toLocaleLowerCase();
/** Whether a typed name confirms the object's name (spaces, letter case and the kind of dash or quotation mark aside). */
export const sameName = (typed: string | undefined, name: string) => typedAs(typed ?? "") === typedAs(name);
/** Whether what is typed so far can no longer become the name: said at once, not only by a button that stays off. */
export const strayName = (typed: string, name: string) => !typedAs(name).startsWith(typedAs(typed));

/**
 * Whether a lifetime budget is spent, or so nearly (1 % left) that Meta may have stopped the object already: a higher
 * one makes it spend again. Offset units.
 */
export const usedUp = (lifetime: bigint, left: bigint) => left * BigInt(100) <= lifetime;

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
  /** What it may spend once resumed; null for every other change. */
  spends: Spending | null;
  /** The object's own switch is on. */
  running: boolean;
};

/**
 * What a change does, in words: pausing stops the ads (with today's spend so far); resuming starts them again, with the budget they may spend; a budget
 * change says the old and new amount, the change in %, and the spend it implies (per day for a daily budget, what is
 * left to spend for a lifetime one), and that a running object whose lifetime budget was (nearly) used up starts spending again.
 */
export function changeEffect(t: ChangeT, format: ChangeFormat, c: EffectInput): string {
  const spend = format.number(c.spendToday, { style: "currency", currency: c.currency });
  if (c.field === "status") {
    if (c.after === "paused") return t("effect.pause", { type: c.type, spend });
    return `${t(c.spends?.heldBy.length ? "effect.resumeHeld" : "effect.resume", { type: c.type, spend })}${c.spends ? ` ${spendingText(t, format, c.type, c.spends, c.currency)}` : ""}`;
  }
  const before = BigInt(c.before);
  const after = BigInt(c.after);
  const change = format.number(Number(after - before) / Number(before), { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 });
  const values = { before: money(format, before, c.currency), after: money(format, after, c.currency), change };
  if (c.field === "daily_budget") return `${t("effect.daily", values)} ${t("effect.dailySpend", { amount: values.after })}`;
  const remaining = c.budgetRemaining === null ? null : BigInt(c.budgetRemaining) + after - before;
  const left = remaining === null ? "" : ` ${t("effect.lifetimeLeft", { amount: money(format, remaining > BigInt(0) ? remaining : BigInt(0), c.currency) })}`;
  const again = c.running && after > before && c.budgetRemaining !== null && usedUp(before, BigInt(c.budgetRemaining)) && remaining !== null && remaining > BigInt(0);
  return `${again ? `${t("effect.startsAgain", { type: c.type })} ` : ""}${t("effect.lifetime", values)}${left}`;
}
