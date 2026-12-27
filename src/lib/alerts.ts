import { and, type AnyColumn, arrayContained, arrayContains, asc, desc, eq, gt, inArray, isNull, lte, ne, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, adAccount, alert, type AlertChannel, type AlertKind, alertRule, type AlertSubjectType, appSetting, campaign, notification, user } from "@/db/schema";
import type { AlertFacts } from "@/lib/alert-messages";
import { costAbove, type Firing, frequencyAbove, lifetimeBudgetEnding, parseRule, spendCapUsed, spendWithoutLeads } from "@/lib/alert-rules";
import { periodGap } from "@/lib/ad-backfill";
import { campaignReach } from "@/lib/ads-sync";
import type { ReachById } from "@/lib/ads-types";
import { reachOf } from "@/lib/meta-insights";
import { counted, forLeads } from "@/lib/counted";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { leadKnowledge } from "@/lib/lead-access";
import { lastDays } from "@/lib/report-period";
import type { Result, Tx } from "@/lib/team";

// Alerts (feature 010): rules members set on /alerts, and the worker's evaluation that opens and resolves alerts.

const SNOOZE_MS = 24 * 60 * 60_000;
const HISTORY_MS = 30 * 24 * 60 * 60_000;
const RULE_EVENTS = ["alert_rule_created", "alert_rule_updated", "alert_rule_deleted"] as const;
const LIVE_CAMPAIGN = ["active", "in_process", "with_issues"] as const;

type Rule = typeof alertRule.$inferSelect;

/** Tracked accounts and recent campaigns a rule can watch (the form's scope list). */
export async function alertScopes() {
  const [accounts, campaigns] = await Promise.all([
    db.select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency }).from(adAccount).where(eq(adAccount.tracked, true)).orderBy(asc(adAccount.name)),
    db
      .select({ id: campaign.id, name: campaign.name, accountId: campaign.adAccountId, currency: adAccount.currency })
      .from(campaign)
      .innerJoin(adAccount, and(eq(adAccount.id, campaign.adAccountId), eq(adAccount.tracked, true)))
      .where(
        or(
          inArray(campaign.status, LIVE_CAMPAIGN),
          sql`exists (select 1 from campaign_day d where d.campaign_id = ${campaign.id} and d.day >= current_date - 30)`,
          sql`${campaign.id} in (select scope_campaign_id from alert_rule where scope_campaign_id is not null)`,
        ),
      )
      .orderBy(asc(adAccount.name), asc(campaign.name))
      .limit(500),
  ]);
  return { accounts, campaigns };
}

/** A rule with the names of what it watches (null scope ids: every tracked account). */
export type RuleRow = {
  id: string;
  kind: AlertKind;
  scopeAccountId: string | null;
  scopeCampaignId: string | null;
  accountName: string | null;
  campaignName: string | null;
  currency: string | null;
  threshold: number;
  windowDays: number;
  channels: AlertChannel[];
  active: boolean;
  seen: RuleSeen;
};

/** What a member saw of a rule when asked about deleting it: as it was last changed, and the alerts that go with it. */
export const ruleSeen = z.object({ at: z.number(), alerts: z.number() });
export type RuleSeen = z.infer<typeof ruleSeen>;
/** All its alerts, open and resolved; for a query over `alert_rule`. */
export const alertCount = sql<number>`(select count(*)::int from alert a where a.rule_id = alert_rule.id)`;

/** Every rule with the names of what it watches. */
export async function listRules(): Promise<RuleRow[]> {
  const rows = await db
    .select({
      id: alertRule.id,
      kind: alertRule.kind,
      scopeAccountId: alertRule.scopeAccountId,
      scopeCampaignId: alertRule.scopeCampaignId,
      accountName: adAccount.name,
      campaignName: campaign.name,
      currency: adAccount.currency,
      threshold: sql<number>`${alertRule.threshold}::float8`,
      windowDays: alertRule.windowDays,
      channels: alertRule.channels,
      active: alertRule.active,
      updatedAt: alertRule.updatedAt,
      alerts: alertCount,
    })
    .from(alertRule)
    .leftJoin(adAccount, eq(adAccount.id, alertRule.scopeAccountId))
    .leftJoin(campaign, eq(campaign.id, alertRule.scopeCampaignId))
    .orderBy(asc(alertRule.createdAt));
  return rows.map(({ updatedAt, alerts, ...r }) => ({ ...r, seen: { at: updatedAt.getTime(), alerts } }));
}

const ruleDetail = (r: Pick<Rule, "kind" | "threshold" | "windowDays" | "scopeAccountId" | "scopeCampaignId" | "channels" | "active">) =>
  [r.kind, Number(r.threshold), `${r.windowDays} d`, r.scopeCampaignId ? `campaign:${r.scopeCampaignId}` : r.scopeAccountId ? `account:${r.scopeAccountId}` : "all", r.channels.join("+"), r.active ? "on" : "off"].join(" · ");

type Watch = Pick<typeof alertRule.$inferSelect, "kind" | "scopeAccountId" | "scopeCampaignId" | "windowDays" | "channels" | "active"> & { threshold?: string };
/** Rules that alert about the same to the same people, without `threshold` at any amount: a second one only alerts twice. */
const sameRule = (r: Watch) =>
  and(
    eq(alertRule.kind, r.kind),
    r.scopeAccountId ? eq(alertRule.scopeAccountId, r.scopeAccountId) : isNull(alertRule.scopeAccountId),
    r.scopeCampaignId ? eq(alertRule.scopeCampaignId, r.scopeCampaignId) : isNull(alertRule.scopeCampaignId),
    r.threshold === undefined ? undefined : eq(alertRule.threshold, r.threshold),
    // Older rules of a budget have another one, which says nothing.
    r.kind === "budget_ending" ? undefined : eq(alertRule.windowDays, r.windowDays),
    arrayContains(alertRule.channels, r.channels),
    arrayContained(alertRule.channels, r.channels),
    eq(alertRule.active, r.active),
  );
/** Whoever makes or changes a rule, one after the other: two at once would both find none like theirs. */
const lockRules = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('alert_rule'))`);

/** Creates (`id` null) or changes a rule after validating it; the scope must be a tracked account or one of its campaigns. */
export async function saveRule(memberId: string, id: string | null, input: unknown): Promise<Result> {
  const parsed = parseRule(input);
  if (!parsed.ok) return parsed;
  const r = parsed.value;
  let scopeAccountId: string | null = null;
  let scopeCampaignId: string | null = null;
  if (r.scope.kind === "account") {
    const [found] = await db.select({ id: adAccount.id }).from(adAccount).where(and(eq(adAccount.id, r.scope.id), eq(adAccount.tracked, true)));
    if (!found) return { ok: false, error: "alert_scope_invalid" };
    scopeAccountId = found.id;
  } else if (r.scope.kind === "campaign") {
    const [found] = await db
      .select({ id: campaign.id, accountId: campaign.adAccountId })
      .from(campaign)
      .innerJoin(adAccount, and(eq(adAccount.id, campaign.adAccountId), eq(adAccount.tracked, true)))
      .where(eq(campaign.id, r.scope.id));
    if (!found) return { ok: false, error: "alert_scope_invalid" };
    [scopeAccountId, scopeCampaignId] = [found.accountId, found.id];
  }
  const values = { kind: r.kind, scopeAccountId, scopeCampaignId, threshold: String(r.threshold), windowDays: r.windowDays, channels: r.channels, active: r.active, updatedById: memberId, updatedAt: new Date() };
  return db.transaction(async (tx) => {
    await lockRules(tx);
    // One that is off alerts nobody: a rule can always be switched off, also beside a campaign limit's own that is off.
    const [same] = r.active ? await tx.select({ id: alertRule.id }).from(alertRule).where(and(id ? ne(alertRule.id, id) : undefined, sameRule(values))) : [];
    if (same) return { ok: false, error: "alert_rule_exists" };
    if (id) {
      const [changed] = await tx.update(alertRule).set(values).where(eq(alertRule.id, id)).returning({ id: alertRule.id });
      if (!changed) return { ok: false, error: "not_found" };
    } else {
      await tx.insert(alertRule).values({ ...values, createdById: memberId });
    }
    await tx.insert(accountEvent).values({ type: id ? "alert_rule_updated" : "alert_rule_created", actorId: memberId, detail: ruleDetail(values) });
    return { ok: true };
  });
}

/** A rule as it is now, which nobody changes and which gets no alert until the transaction ends. */
export async function lockRule(tx: Tx, where: SQL | undefined): Promise<{ rule: Rule; seen: RuleSeen } | null> {
  await lockRules(tx);
  const [rule] = await tx.select().from(alertRule).where(where).for("update");
  return rule ? { rule, seen: { at: rule.updatedAt.getTime(), alerts: await tx.$count(alert, eq(alert.ruleId, rule.id)) } } : null;
}

/** Deletes a rule with its alerts (that it was deleted stays in the audit log); with `seen` only while that still holds. */
export async function deleteRule(memberId: string, id: string, seen?: RuleSeen): Promise<Result> {
  return db.transaction(async (tx) => {
    const found = await lockRule(tx, eq(alertRule.id, id));
    if (!found) return { ok: false, error: "not_found" };
    if (seen && (found.seen.at !== seen.at || found.seen.alerts !== seen.alerts)) return { ok: false, error: "alert_rule_changed" };
    await tx.delete(alertRule).where(eq(alertRule.id, id));
    await tx.insert(accountEvent).values({ type: "alert_rule_deleted", actorId: memberId, detail: ruleDetail(found.rule) });
    return { ok: true };
  });
}

/** Switches a rule off, which keeps its alerts; said again it stays off. Refused when it was changed after `at`. */
export async function switchRuleOff(memberId: string, id: string, at: number): Promise<Result> {
  return db.transaction(async (tx) => {
    const found = await lockRule(tx, eq(alertRule.id, id));
    if (!found) return { ok: false, error: "not_found" };
    if (!found.rule.active) return { ok: true };
    if (found.seen.at !== at) return { ok: false, error: "alert_rule_changed" };
    await tx.update(alertRule).set({ active: false, updatedById: memberId, updatedAt: new Date() }).where(eq(alertRule.id, id));
    await tx.insert(accountEvent).values({ type: "alert_rule_updated", actorId: memberId, detail: ruleDetail({ ...found.rule, active: false }) });
    return { ok: true };
  });
}

/** The rule of a campaign's maximum CPL, at that maximum: a member who changed what it watches or from when made it theirs. */
export const campaignRule = (campaignId: string, max: string | AnyColumn) => and(eq(alertRule.kind, "cpl_above"), eq(alertRule.scopeCampaignId, campaignId), eq(alertRule.threshold, max));

/** What the rule made for a campaign's maximum watches, until a member changes its channels or window: the standard one. */
const standardRule = (accountId: string, campaignId: string) => ({ kind: "cpl_above" as const, scopeAccountId: accountId, scopeCampaignId: campaignId, windowDays: 7, channels: ["email", "slack"] as AlertChannel[] });
/** The amounts at which a standard rule somebody made by hand watches the campaign now; `ownId` is the maximum's own rule. */
export async function amountsByHand(on: Tx | typeof db, accountId: string, campaignId: string, ownId: string | null): Promise<number[]> {
  const rows = await on
    .select({ amount: sql<number>`${alertRule.threshold}::float8` })
    .from(alertRule)
    .where(and(ownId ? ne(alertRule.id, ownId) : undefined, sameRule({ ...standardRule(accountId, campaignId), active: true })));
  return rows.map((r) => r.amount);
}

/**
 * Keeps the rule of a campaign's maximum CPL (feature 025) in step with it and returns its id: made once it is wanted,
 * moved to the new `threshold`, switched off when not `active` (its channels and alerts stay), deleted without a maximum.
 * Where a standard one made by hand watches at that amount (`amountsByHand`), nothing is made or switched on beside it: an
 * own one that is standard too is switched off and keeps its alerts, one a member changed stays as it is or is switched off.
 * Theirs is never linked, so that nothing here ever changes or deletes it.
 */
export async function keepCampaignRule(tx: Tx, memberId: string, r: { rule: { id: string; threshold: string } | null; accountId: string; campaignId: string; threshold: number | null; active: boolean }): Promise<string | null> {
  await lockRules(tx);
  const log = (type: (typeof RULE_EVENTS)[number], rule: Rule) => tx.insert(accountEvent).values({ type, actorId: memberId, detail: ruleDetail(rule) });
  const [mine] = r.rule ? await tx.select().from(alertRule).where(and(eq(alertRule.id, r.rule.id), campaignRule(r.campaignId, r.rule.threshold))).for("update") : [];
  if (r.threshold === null) {
    if (mine) {
      await tx.delete(alertRule).where(eq(alertRule.id, mine.id));
      await log("alert_rule_deleted", mine);
    }
    return null;
  }
  const byHand = (await amountsByHand(tx, r.accountId, r.campaignId, mine?.id ?? null)).includes(r.threshold);
  const made = standardRule(r.accountId, r.campaignId);
  const standard = mine?.windowDays === made.windowDays && made.channels.every((c) => mine.channels.includes(c));
  const values = { threshold: String(r.threshold), active: r.active && (!byHand || Boolean(mine?.active && !standard)), updatedById: memberId, updatedAt: new Date() };
  if (mine) {
    const [changed] = await tx.update(alertRule).set(values).where(eq(alertRule.id, mine.id)).returning();
    await log("alert_rule_updated", changed);
    return changed.id;
  }
  if (!values.active) return null;
  const [created] = await tx.insert(alertRule).values({ ...made, ...values, createdById: memberId }).returning();
  await log("alert_rule_created", created);
  return created.id;
}

/** No notification about this alert (or its reopening) for 24 hours. */
export async function snoozeAlert(id: string, now = new Date()): Promise<Result> {
  const [row] = await db
    .update(alert)
    .set({ snoozedUntil: new Date(now.getTime() + SNOOZE_MS) })
    .where(and(eq(alert.id, id), isNull(alert.resolvedAt)))
    .returning({ id: alert.id });
  return row ? { ok: true } : { ok: false, error: "not_found" };
}

/** An alert with its rule and subject: the account or campaign name, its ad account and currency. */
export type AlertRow = AlertFacts & { id: string; subjectId: string; accountId: string | null; openedAt: Date; resolvedAt: Date | null; snoozedUntil: Date | null; /** Closed because its account had not synced for the whole window, not because the condition was over. */ unchecked: boolean };

function alertRows(where: SQL | undefined, order: SQL, limit: number): Promise<AlertRow[]> {
  return db
    .select({
      id: alert.id,
      kind: alertRule.kind,
      windowDays: alertRule.windowDays,
      subjectType: alert.subjectType,
      subjectId: alert.subjectId,
      subjectName: sql<string>`coalesce(${campaign.name}, ${adAccount.name}, ${alert.subjectId})`,
      accountId: adAccount.id,
      currency: sql<string>`coalesce(${adAccount.currency}, 'USD')`,
      value: sql<number>`${alert.value}::float8`,
      threshold: sql<number>`${alert.threshold}::float8`,
      openedAt: alert.openedAt,
      resolvedAt: alert.resolvedAt,
      snoozedUntil: alert.snoozedUntil,
      // shortcut: read from the last sync, not kept: once the account syncs again, the closed alert reads like any other.
      unchecked: sql<boolean>`(${alert.resolvedAt} is not null and (${adAccount.lastSyncedAt} is null or ${adAccount.lastSyncedAt} < ${alert.resolvedAt} - ${alertRule.windowDays} * interval '1 day'))`,
    })
    .from(alert)
    .innerJoin(alertRule, eq(alertRule.id, alert.ruleId))
    .leftJoin(campaign, and(eq(alert.subjectType, "campaign"), eq(campaign.id, alert.subjectId)))
    .leftJoin(adAccount, eq(adAccount.id, sql`case when ${alert.subjectType} = 'account' then ${alert.subjectId} else ${campaign.adAccountId} end`))
    .where(where)
    .orderBy(order)
    .limit(limit);
}

/** Open alerts (newest first), the count of all open ones. */
export async function openAlerts(limit = 200) {
  const [rows, [{ count }]] = await Promise.all([
    alertRows(isNull(alert.resolvedAt), desc(alert.openedAt), limit),
    db.select({ count: sql<number>`count(*)::int` }).from(alert).where(isNull(alert.resolvedAt)),
  ]);
  return { rows, count };
}

/** What `/alerts` shows besides the rules: open alerts, those resolved in the last 30 days, rule changes. */
export async function alertsOverview(now = new Date()) {
  const [open, resolved, history] = await Promise.all([
    openAlerts(),
    alertRows(gt(alert.resolvedAt, new Date(now.getTime() - HISTORY_MS)), desc(alert.resolvedAt), 200),
    db
      .select({ id: accountEvent.id, type: accountEvent.type, detail: accountEvent.detail, createdAt: accountEvent.createdAt, actor: user.name })
      .from(accountEvent)
      .leftJoin(user, eq(user.id, accountEvent.actorId))
      .where(inArray(accountEvent.type, RULE_EVENTS))
      .orderBy(desc(accountEvent.createdAt))
      .limit(50),
  ]);
  return { open: open.rows, resolved, history };
}

/** An alert to notify about, or null when it is no longer open or is snoozed. */
export async function alertToNotify(id: string, now = new Date()): Promise<AlertFacts | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [row] = await alertRows(and(eq(alert.id, id), isNull(alert.resolvedAt), or(isNull(alert.snoozedUntil), lte(alert.snoozedUntil, now))), asc(alert.id), 1);
  return row ?? null;
}

// ---- Evaluation

/** `unsure`: some of its leads may not have reached us, so a cost per qualified lead or meeting is at most what it says. */
type Facts = { spend: number; leads: number; qualified: number | null; meetings: number | null; unsure: boolean };
/**
 * `stale`: accounts with days of the window missing: nothing opens by what a lead costs there, and what is open stays. `lost`: their last
 * sync is older than the whole window: nothing of it can be checked any more, so what is open is closed (`AlertRow.unchecked`).
 */
type Window = { stale: Set<string>; lost: Set<string>; accounts: Map<string, Facts & { since: string; today: string }>; campaigns: Map<string, Facts & { accountId: string; impressions: number; gone: boolean }> };
type Budgets = { caps: Map<string, { spent: number; cap: number }>; lifetime: Map<string, { accountId: string; remaining: number; lastThreeDays: number }> };
type Outcome = { firing: Map<string, Firing & { type: AlertSubjectType; id: string }>; unknown: Set<string>; stale: Set<string>; lost: Set<string> };

/**
 * Spend and leads of every tracked account and its campaigns over the last `days` days of each account's time zone.
 * Leads come from the lead table (cohort by created time) when the account's leads reach the app, else from the results
 * Meta reports as leads; from whichever says more for a campaign with an ad whose leads are not known or come in elsewhere
 * (`leadKnowledge`). Qualified leads and meetings come only from the lead table. An account's figures are what its cost is
 * judged by, so ads lead forms say nothing about are not in them (`forLeads`); a rule set on their campaign still sees them.
 */
async function windowFacts(days: number, now: Date): Promise<Window> {
  const at = now.toISOString();
  const accounts = await db.execute<{ id: string; today: string; since: string; lead_access: boolean }>(sql`
      select a.id, (${at}::timestamptz at time zone a.time_zone)::date::text today, ((${at}::timestamptz at time zone a.time_zone)::date - ${days - 1}::int)::text since,
        (c.kind = 'zernio' or coalesce(c.lead_scopes_ok, false) or exists (select 1 from lead l where l.ad_account_id = a.id)) lead_access
      from ad_account a left join meta_connection c on c.id = a.connection_id
      where a.tracked`);
  // The accounts' days differ by one at most.
  const dates = accounts.rows.flatMap((a) => [a.since, a.today]).sort();
  const known = await leadKnowledge(accounts.rows.map((a) => a.id), { since: dates[0], until: dates[dates.length - 1] }, { now });
  const elsewhere = [...known.values()].flatMap((k) => [...k.elsewhere.ad]);
  const rows = await db.execute<Record<string, string | null> & { gone: boolean }>(sql`
      with acc as (
        select id, time_zone, (${at}::timestamptz at time zone time_zone)::date today from ad_account where tracked
      ), spend as (
        select d.ad_account_id account_id, d.campaign_id, sum(d.spend) spend, sum(d.impressions) impressions,
          coalesce(sum(d.results) filter (where d.result_type ilike '%lead%'), 0) insight_leads,
          sum(d.spend) filter (where ${forLeads("d", elsewhere)}) for_spend,
          sum(d.results) filter (where d.result_type ilike '%lead%' and ${forLeads("d", elsewhere)}) for_insight_leads
        from ad_day d join acc on acc.id = d.ad_account_id
        where d.day between acc.today - ${days - 1}::int and acc.today
        group by 1, 2
      ), leads as (
        select l.ad_account_id account_id, coalesce(l.campaign_id, '') campaign_id, count(*) leads, count(*) filter (where l.qualified_at is not null) qualified,
          count(*) filter (where l.meeting_booked_at is not null) meetings, count(*) filter (where ${forLeads("l", elsewhere)}) for_leads,
          count(*) filter (where l.qualified_at is not null and ${forLeads("l", elsewhere)}) for_qualified,
          count(*) filter (where l.meeting_booked_at is not null and ${forLeads("l", elsewhere)}) for_meetings
        from lead l join acc on acc.id = l.ad_account_id
        where ${counted} and (l.created_time at time zone 'UTC' at time zone acc.time_zone)::date between acc.today - ${days - 1}::int and acc.today
        group by 1, 2
      )
      select coalesce(s.account_id, le.account_id) account_id, nullif(coalesce(s.campaign_id, le.campaign_id), '') campaign_id,
        coalesce((select c.status in ('archived', 'deleted') from campaign c where c.id = s.campaign_id), false) gone, s.spend, s.impressions, s.insight_leads, le.leads, le.qualified, le.meetings,
        s.for_spend, s.for_insight_leads, le.for_leads, le.for_qualified, le.for_meetings
      from spend s full join leads le on le.account_id = s.account_id and le.campaign_id = s.campaign_id`);
  const access = new Map(accounts.rows.map((a) => [a.id, a.lead_access]));
  const stored = await db.select({ id: adAccount.id, storedSince: adAccount.storedSince, lastSyncedAt: adAccount.lastSyncedAt, timeZone: adAccount.timeZone }).from(adAccount).where(eq(adAccount.tracked, true));
  const window: Window = {
    stale: new Set(stored.filter((a) => periodGap(a, lastDays(days, now, a.timeZone), now)).map((a) => a.id)),
    lost: new Set(stored.filter((a) => !a.lastSyncedAt || now.getTime() - a.lastSyncedAt.getTime() > days * 86_400_000).map((a) => a.id)),
    accounts: new Map(accounts.rows.map((a) => [a.id, { spend: 0, leads: 0, qualified: a.lead_access ? 0 : null, meetings: a.lead_access ? 0 : null, unsure: Boolean(known.get(a.id)?.unread), since: a.since, today: a.today }])),
    campaigns: new Map(),
  };
  for (const r of rows.rows) {
    const accountId = r.account_id as string;
    const k = known.get(accountId);
    const missing = k?.unknown.campaign.has(r.campaign_id ?? "") ?? false;
    const unsure = missing || (k?.elsewhere.campaign.has(r.campaign_id ?? "") ?? false);
    const has = access.get(accountId);
    const leadsOf = (ours: string | null, metas: string | null, both: boolean) => (!has ? Number(metas ?? 0) : both ? Math.max(Number(ours ?? 0), Number(metas ?? 0)) : Number(ours ?? 0));
    const f = { spend: Number(r.spend ?? 0), leads: leadsOf(r.leads, r.insight_leads, unsure), qualified: has ? Number(r.qualified ?? 0) : null, meetings: has ? Number(r.meetings ?? 0) : null, unsure };
    const total = window.accounts.get(accountId);
    if (total) {
      total.spend += Number(r.for_spend ?? 0);
      total.leads += leadsOf(r.for_leads, r.for_insight_leads, missing);
      if (total.qualified !== null) total.qualified += Number(r.for_qualified ?? 0);
      if (total.meetings !== null) total.meetings += Number(r.for_meetings ?? 0);
    }
    if (r.campaign_id) window.campaigns.set(r.campaign_id as string, { ...f, accountId, impressions: Number(r.impressions ?? 0), gone: r.gone });
  }
  return window;
}

/** Spend caps of tracked accounts, and live campaigns with a lifetime budget with their spend of the 3 days before today. */
async function budgetFacts(now: Date): Promise<Budgets> {
  const at = now.toISOString();
  const [caps, lifetime] = await Promise.all([
    db.execute<{ id: string; spent: string; cap: string }>(sql`
      select id, amount_spent_minor::text spent, spend_cap_minor::text cap from ad_account
      where tracked and spend_cap_minor > 0 and amount_spent_minor is not null`),
    db.execute<{ id: string; account_id: string; remaining: string; last3: string }>(sql`
      select c.id, c.ad_account_id account_id, c.budget_remaining::text remaining,
        (select coalesce(sum(d.spend), 0) from ad_day d where d.campaign_id = c.id
          and d.day between (${at}::timestamptz at time zone a.time_zone)::date - 3 and (${at}::timestamptz at time zone a.time_zone)::date - 1)::text last3
      from campaign c join ad_account a on a.id = c.ad_account_id and a.tracked
      where c.lifetime_budget > 0 and c.budget_remaining is not null and (c.status is null or c.status = 'active')`),
  ]);
  return {
    caps: new Map(caps.rows.map((c) => [c.id, { spent: Number(c.spent), cap: Number(c.cap) }])),
    lifetime: new Map(lifetime.rows.map((c) => [c.id, { accountId: c.account_id, remaining: Number(c.remaining), lastThreeDays: Number(c.last3) }])),
  };
}

type Context = {
  window: (days: number) => Promise<Window>;
  budgets: () => Promise<Budgets>;
  reach: (accountId: string, days: number, since: string, today: string) => Promise<ReachById | null>;
};

/** Which subjects of one rule fire, and which could not be judged (their open alerts stay as they are). */
async function judge(rule: Rule, ctx: Context): Promise<Outcome> {
  const window = await ctx.window(rule.windowDays);
  const out: Outcome = { firing: new Map(), unknown: new Set(), stale: window.stale, lost: window.lost };
  const threshold = Number(rule.threshold);
  const set = (type: AlertSubjectType, id: string, firing: Firing | null | undefined) => {
    // A figure past its column (almost no reach) is as good as none.
    if (firing === undefined || (firing && !(Math.abs(firing.value) < 1e16))) out.unknown.add(`${type}:${id}`);
    else if (firing) out.firing.set(`${type}:${id}`, { ...firing, type, id });
  };
  const watched = (id: string) => window.accounts.has(id) && !window.lost.has(id);
  const accounts = rule.scopeCampaignId ? [] : (rule.scopeAccountId ? [rule.scopeAccountId] : [...window.accounts.keys()]).filter(watched);
  // The campaign rule watches, while its account is tracked.
  const scopedCampaign = rule.scopeCampaignId && rule.scopeAccountId && watched(rule.scopeAccountId) ? rule.scopeCampaignId : null;

  if (rule.kind === "cpl_above" || rule.kind === "spend_no_leads" || rule.kind === "cost_per_qualified_above" || rule.kind === "cost_per_meeting_above") {
    // Qualified leads and meetings are unknown (undefined) where the account's leads do not reach the app, or where some may
    // be missing and the cost is only too high without them.
    const check = (f: Facts) => {
      if (rule.kind === "cpl_above") return costAbove(f.spend, f.leads, threshold);
      if (rule.kind === "spend_no_leads") return spendWithoutLeads(f.spend, f.leads, threshold);
      const n = rule.kind === "cost_per_qualified_above" ? f.qualified : f.meetings;
      const firing = n === null ? undefined : costAbove(f.spend, n, threshold);
      return firing && f.unsure ? undefined : firing;
    };
    if (scopedCampaign && !window.stale.has(rule.scopeAccountId as string)) {
      const account = window.accounts.get(rule.scopeAccountId as string);
      const unknown = account?.qualified === null;
      set("campaign", scopedCampaign, check(window.campaigns.get(scopedCampaign) ?? { spend: 0, leads: 0, qualified: unknown ? null : 0, meetings: unknown ? null : 0, unsure: false }));
    }
    for (const id of accounts) if (!window.stale.has(id)) set("account", id, check(window.accounts.get(id) as Facts));
  } else if (rule.kind === "frequency_above") {
    // Meta still tells the frequency of an archived or deleted campaign, which nobody can do anything about.
    const campaigns = (scopedCampaign
      ? [[scopedCampaign, rule.scopeAccountId as string] as const]
      : [...window.campaigns].filter(([, c]) => c.impressions > 0 && accounts.includes(c.accountId)).map(([id, c]) => [id, c.accountId] as const)
    ).filter(([id]) => !window.campaigns.get(id)?.gone);
    for (const [id, accountId] of campaigns) {
      const account = window.accounts.get(accountId);
      const reach = account ? await ctx.reach(accountId, rule.windowDays, account.since, account.today) : null;
      const r = reach?.[id];
      set("campaign", id, reach === null || (r && reachOf(r) === null) ? undefined : r ? frequencyAbove(r.impressions, r.reach, threshold) : null);
    }
  } else {
    const budgets = await ctx.budgets();
    for (const id of accounts) {
      const cap = budgets.caps.get(id);
      if (cap) set("account", id, spendCapUsed(cap.spent, cap.cap, threshold));
    }
    for (const [id, c] of budgets.lifetime) {
      if (scopedCampaign ? id === scopedCampaign : accounts.includes(c.accountId)) set("campaign", id, lifetimeBudgetEnding(c.remaining, c.lastThreeDays));
    }
  }
  return out;
}

/** Opens, updates and resolves one rule's alerts in one transaction; opening queues `alert_opened` on its channels. */
async function apply(rule: Rule, outcome: Outcome, slack: boolean, now: Date) {
  return db.transaction(async (tx) => {
    // One evaluation of a rule at a time (the worker queue is serial; the CLI may run alongside).
    await tx.select({ id: alertRule.id }).from(alertRule).where(eq(alertRule.id, rule.id)).for("update");
    const open = await tx
      .select({ id: alert.id, subjectType: alert.subjectType, subjectId: alert.subjectId, accountId: sql<string | null>`case when ${alert.subjectType} = 'account' then ${alert.subjectId} else ${campaign.adAccountId} end` })
      .from(alert)
      .leftJoin(campaign, and(eq(alert.subjectType, "campaign"), eq(campaign.id, alert.subjectId)))
      .where(and(eq(alert.ruleId, rule.id), isNull(alert.resolvedAt)));
    const openIds = new Map(open.map((a) => [`${a.subjectType}:${a.subjectId}`, a.id]));
    const over = (key: string) => !outcome.firing.has(key) && !outcome.unknown.has(key);
    const resolve = open.filter((a) => outcome.lost.has(a.accountId ?? "") || (over(`${a.subjectType}:${a.subjectId}`) && !outcome.stale.has(a.accountId ?? ""))).map((a) => a.id);
    if (resolve.length) await tx.update(alert).set({ resolvedAt: now }).where(inArray(alert.id, resolve));
    let opened = 0;
    const channels = rule.channels.filter((c) => c === "email" || slack);
    for (const [key, f] of outcome.firing) {
      const figures = { value: f.value.toFixed(4), threshold: f.threshold.toFixed(4) };
      const openId = openIds.get(key);
      if (openId) {
        await tx.update(alert).set(figures).where(eq(alert.id, openId));
        continue;
      }
      // A snooze outlives a quick resolve and reopen of the same subject.
      const [snoozed] = await tx
        .select({ until: alert.snoozedUntil })
        .from(alert)
        .where(and(eq(alert.ruleId, rule.id), eq(alert.subjectType, f.type), eq(alert.subjectId, f.id), gt(alert.snoozedUntil, now)))
        .orderBy(desc(alert.snoozedUntil))
        .limit(1);
      const notify = !snoozed && channels.length > 0;
      const [row] = await tx
        .insert(alert)
        .values({ ruleId: rule.id, subjectType: f.type, subjectId: f.id, ...figures, openedAt: now, snoozedUntil: snoozed?.until ?? null })
        .returning({ id: alert.id });
      if (notify) await tx.insert(notification).values(channels.map((channel) => ({ kind: "alert_opened" as const, channel, subjectId: row.id })));
      opened++;
    }
    return { opened, resolved: resolve.length };
  });
}

/**
 * One evaluation (after an ads sync and hourly): every active rule against the latest figures. A condition that holds
 * opens one alert per rule and subject (notified unless snoozed); one that no longer holds resolves it (not notified),
 * except where days of the window are missing: nobody can tell then, and once all of them are it is closed as such.
 * Alerts of rules turned off are resolved. Reach for frequency is read at most hourly per account and window.
 */
export async function evaluateAlerts(now = new Date(), deps: { reach?: typeof campaignReach } = {}, signal?: AbortSignal) {
  const resolvedOff = await db
    .update(alert)
    .set({ resolvedAt: now })
    .where(and(isNull(alert.resolvedAt), inArray(alert.ruleId, db.select({ id: alertRule.id }).from(alertRule).where(eq(alertRule.active, false)))))
    .returning({ id: alert.id });
  const rules = await db.select().from(alertRule).where(eq(alertRule.active, true)).orderBy(asc(alertRule.createdAt));
  if (!rules.length) return { rules: 0, opened: 0, resolved: resolvedOff.length };
  const [slack] = await db.select({ name: appSetting.name }).from(appSetting).where(eq(appSetting.name, "slack"));
  const windows = new Map<number, Promise<Window>>();
  const reaches = new Map<string, Promise<ReachById | null>>();
  let budgets: Promise<Budgets> | undefined;
  const readReach = deps.reach ?? campaignReach;
  const ctx: Context = {
    window: (days) => {
      let facts = windows.get(days);
      if (!facts) windows.set(days, (facts = windowFacts(days, now)));
      return facts;
    },
    budgets: () => (budgets ??= budgetFacts(now)),
    reach: (accountId, days, since, today) => {
      const key = `${accountId}|${days}`;
      let reach = reaches.get(key);
      if (!reach) reaches.set(key, (reach = readReach(accountId, days, since, today, { now })));
      return reach;
    },
  };
  let opened = 0;
  let resolved = resolvedOff.length;
  await eachAlone("alerts: a rule", rules, async (rule) => {
    const result = await apply(rule, await judge(rule, ctx), Boolean(slack), now);
    opened += result.opened;
    resolved += result.resolved;
  }, signal);
  return { rules: rules.length, opened, resolved };
}
