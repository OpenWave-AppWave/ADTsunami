import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { accountEvent, ad, adAccount, adScore, adWindow } from "@/db/schema";
import { type AdBadge, type AdFigures, type Baseline, classifyAd, DEFAULT_SCORE_RULES, improvement, type Score, type ScoreReason, type ScoreRules, scoreRulesSchema } from "@/lib/ad-score-rules";
import type { ReachById } from "@/lib/ads-types";
import { MAY_HAVE_LANDED } from "@/lib/ad-changes";
import { adWindowReach, type ProviderDeps, syncWindow } from "@/lib/ads-sync";
import { counted, forLeads, otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { leadsOf } from "@/lib/lead-access";
import { readSetting, writeSetting } from "@/lib/lead-alerts";
import { addDays } from "@/lib/report-period";
import type { Result } from "@/lib/team";

// Winners and creative fatigue (feature 012): the worker scores each tracked account's ads after a sync; pages read
// the stored badges (`ad_score`). Leads are the CRM's own (`lead` table, created in the window, account time zone).

const ACCOUNTS_PER_TICK = 10;

/** The team's rules ("Ocena reklam" on `/settings/leads`); the defaults until saved. */
export async function scoreRules(): Promise<ScoreRules> {
  return (await readSetting("ad_scoring", scoreRulesSchema)) ?? DEFAULT_SCORE_RULES;
}

/** Saves the rules; every tracked account is scored again at the worker's next tick. */
export async function saveScoreRules(memberId: string, input: unknown): Promise<Result> {
  const parsed = scoreRulesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid" };
  await db.transaction(async (tx) => {
    await writeSetting(tx, "ad_scoring", parsed.data, memberId);
    await tx.insert(accountEvent).values({ type: "ad_scoring_saved", actorId: memberId, detail: `${parsed.data.windowDays} d` });
    await tx.update(adAccount).set({ scoredAt: null });
  });
  return { ok: true };
}

type Account = { id: string; timeZone: string };
export type ComputedScore = Score & { adId: string; spend: number; leads: number; qualified: number; frequency: number | null; ctrRecent: number | null; ctrBefore: number | null };

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const ratio = (a: unknown, b: unknown) => (num(b) > 0 ? num(a) / num(b) : null);

/**
 * When each ad of an account last became another ad through ADTsunami (`renewed_id`, `renewed_on` the day, `renewed_at`):
 * an edit of what people see (more than its name), or a new audience or placements of its ad set. What it spent and
 * brought until the end of that day was, at least in part, the ad before, and says nothing of this one. `resumed`: being
 * switched on counts as well, for the plan alone: what a member started again on purpose is not paused for its old spend.
 */
export const renewals = (account: Account, resumed = false) => sql`(
  select a.id renewed_id, max(c.at) renewed_at, (max(c.at) at time zone 'UTC' at time zone ${account.timeZone})::date renewed_on
  from (
    select object_id, max(coalesce(applied_at, requested_at)) at from ad_change
    where ad_account_id = ${account.id} and ${MAY_HAVE_LANDED}
      and case when field = 'edit' and object_type = 'ad' then after::jsonb - 'name' <> '{}'::jsonb
        when field = 'edit' and object_type = 'adset' then jsonb_exists(after::jsonb, 'targeting')
        else ${resumed}::boolean and object_type = 'ad' and field = 'status' and after = 'active' end
    group by 1
  ) c join ad a on a.ad_account_id = ${account.id} and (a.id = c.object_id or a.adset_id = c.object_id)
  group by 1)`;

/**
 * The ads that became another one within a period (`renewals`), and the day. `mixed`: only those with spend or leads of the
 * period from before that day, whose figures are of both and cannot be judged; a new one has no others.
 */
export async function renewedIn(account: Account, { since, until }: { since: string; until: string }, mixed = false): Promise<Map<string, string>> {
  const before = sql`and (exists (select 1 from ad_day d where d.ad_id = renewed_id and d.day >= ${since} and d.day < renewed_on and d.spend > 0)
    or exists (select 1 from lead l where l.ad_id = renewed_id and ${counted} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date >= ${since} and (l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date < renewed_on))`;
  const { rows } = await db.execute<{ id: string; day: string }>(sql`select renewed_id id, renewed_on::text as day from ${renewals(account)} n where renewed_on between ${since} and ${until} ${mixed ? before : sql``}`);
  return new Map(rows.map((r) => [r.id, r.day]));
}

/**
 * Every ad of the account with spend or leads in the window since it was last changed (`renewals`), judged against the account over the same window. Fatigue
 * looks at fixed spans ending today: frequency over 7 days (`reach`), CTR of the last 3 days against the 7 before them,
 * CPL of the last 7 days against the 7 before them.
 */
export async function computeScores(account: Account, rules: ScoreRules, today: string, reach: ReachById | null): Promise<{ baseline: Baseline; ads: ComputedScore[] }> {
  const since = addDays(today, -(rules.windowDays - 1));
  const [d2, d3, d6, d7, d9, d13] = [2, 3, 6, 7, 9, 13].map((n) => addDays(today, -n));
  const from = since < d13 ? since : d13;
  const leadDay = sql`(l.created_time at time zone 'UTC' at time zone ${account.timeZone})::date`;
  const known = await leadsOf(account.id, { since, until: today });
  const [{ rows }, { rows: totals }] = await Promise.all([
    db.execute<Record<string, string | boolean | null>>(sql`
      with n as ${renewals(account)}, d as (
        select ad_id,
          sum(spend) filter (where day >= ${since}) spend,
          sum(impressions) filter (where day >= ${d2}) imp_recent, sum(clicks) filter (where day >= ${d2}) clk_recent,
          sum(impressions) filter (where day between ${d9} and ${d3}) imp_before, sum(clicks) filter (where day between ${d9} and ${d3}) clk_before,
          sum(spend) filter (where day >= ${d6}) spend_recent, sum(spend) filter (where day between ${d13} and ${d7}) spend_before
        from ad_day left join n on n.renewed_id = ad_id where ad_account_id = ${account.id} and day between ${from} and ${today} and (renewed_on is null or day > renewed_on)
        group by 1
      ), l as (
        select ad_id,
          count(*) filter (where day >= ${since}) leads,
          count(*) filter (where day >= ${since} and qualified_at is not null) qualified,
          count(*) filter (where day >= ${d6}) leads_recent,
          count(*) filter (where day between ${d13} and ${d7}) leads_before
        from (select l.ad_id, l.qualified_at, ${leadDay} as day from lead l where l.ad_account_id = ${account.id} and ${counted} and l.ad_id is not null) x left join n on n.renewed_id = ad_id
        where day between ${from} and ${today} and (renewed_on is null or day > renewed_on)
        group by 1
      )
      select ad.id ad_id, d.spend, d.imp_recent, d.clk_recent, d.imp_before, d.clk_before, d.spend_recent, d.spend_before, l.leads, l.qualified, l.leads_recent, l.leads_before, exists (select 1 from campaign g where g.id = ad.campaign_id and ${otherObjective("g")}) other_goal
      from ad left join d on d.ad_id = ad.id left join l on l.ad_id = ad.id
      where ad.id in (select ad_id from d union select ad_id from l) and (coalesce(d.spend, 0) > 0 or coalesce(l.leads, 0) > 0)`),
    db.execute<Record<string, string | null>>(sql`
      select (select coalesce(sum(d.spend), 0) from ad_day d where d.ad_account_id = ${account.id} and d.day between ${since} and ${today} and ${forLeads("d", known.unsure)}) spend, count(*) leads, count(*) filter (where l.qualified_at is not null) qualified
      from lead l where l.ad_account_id = ${account.id} and ${counted} and ${forLeads("l", known.unsure)} and ${leadDay} between ${since} and ${today}`),
  ]);
  const baseline = { cpl: ratio(totals[0].spend, totals[0].leads), cpq: ratio(totals[0].spend, totals[0].qualified) };
  const ads = rows.map((r) => {
    const window = reach?.[r.ad_id as string];
    const figures: AdFigures = {
      otherGoal: r.other_goal === true || known.elsewhere.ad.has(r.ad_id as string),
      leadsUnread: known.unknown.ad.has(r.ad_id as string),
      spend: num(r.spend),
      leads: num(r.leads),
      qualified: num(r.qualified),
      frequency: window ? ratio(window.impressions, window.reach) : null,
      ctrRecent: ratio(r.clk_recent, r.imp_recent),
      ctrBefore: ratio(r.clk_before, r.imp_before),
      cplRecent: ratio(r.spend_recent, r.leads_recent),
      cplBefore: ratio(r.spend_before, r.leads_before),
    };
    return { adId: r.ad_id as string, ...figures, ...classifyAd(figures, baseline, rules) };
  });
  return { baseline, ads };
}

const decimal = (v: number | null) => (v === null ? null : String(v));
const UPDATED = ["adAccountId", "badge", "tired", "windowDays", "spend", "leads", "qualified", "cpl", "baselineCpl", "cpq", "baselineCpq", "frequency", "ctrRecent", "ctrBefore", "reasons", "computedAt"] as const;

export type ScoreDeps = ProviderDeps & { now?: Date };

/**
 * Scores one account's ads and stores them (ads no longer in the window lose their score). Frequency comes from the
 * day's reach reading (one call per account per day); a failed read leaves fatigue to yesterday's reading or unjudged.
 */
export async function scoreAccount(accountId: string, deps: ScoreDeps = {}) {
  const [account] = await db.select({ id: adAccount.id, timeZone: adAccount.timeZone, lastSyncedAt: adAccount.lastSyncedAt }).from(adAccount).where(eq(adAccount.id, accountId));
  if (!account) return 0;
  const today = syncWindow(account.timeZone, deps.now ?? new Date()).until;
  const [rules, reach] = await Promise.all([scoreRules(), adWindowReach(account.id, today, deps)]);
  const { baseline, ads } = await computeScores(account, rules, today, reach);
  const computedAt = new Date();
  await db.transaction(async (tx) => {
    // The minute's round and a refresh may score the account at the same moment.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ad_score:${account.id}`}))`);
    const kept = ads.map((a) => a.adId);
    await tx.delete(adScore).where(and(eq(adScore.adAccountId, account.id), kept.length ? sql`${adScore.adId} not in (${sql.join(kept.map((id) => sql`${id}`), sql`, `)})` : undefined));
    if (ads.length) {
      const values = ads.map((a) => ({
        adId: a.adId,
        adAccountId: account.id,
        badge: a.badge,
        tired: a.tired,
        windowDays: rules.windowDays,
        spend: String(a.spend),
        leads: a.leads,
        qualified: a.qualified,
        cpl: decimal(a.cpl),
        baselineCpl: decimal(baseline.cpl),
        cpq: decimal(a.cpq),
        baselineCpq: decimal(baseline.cpq),
        frequency: decimal(a.frequency),
        ctrRecent: decimal(a.ctrRecent),
        ctrBefore: decimal(a.ctrBefore),
        reasons: a.reasons,
        computedAt,
      }));
      await tx
        .insert(adScore)
        .values(values)
        .onConflictDoUpdate({ target: adScore.adId, set: Object.fromEntries(UPDATED.map((k) => [k, sql.raw(`excluded.${adScore[k].name}`)])) });
    }
    // Scored as of the sync read above: a sync that lands meanwhile makes the account due again.
    await tx.update(adAccount).set({ scoredAt: account.lastSyncedAt ?? computedAt }).where(eq(adAccount.id, account.id));
  });
  return ads.length;
}

/** One worker tick: scores tracked accounts synced since their last scoring (or whose rules changed), up to 10. */
export async function scoreDueAccounts(deps: ScoreDeps = {}, signal?: AbortSignal) {
  const due = await db
    .select({ id: adAccount.id })
    .from(adAccount)
    .where(and(eq(adAccount.tracked, true), eq(adAccount.access, "ok"), isNotNull(adAccount.lastSyncedAt), sql`(${adAccount.scoredAt} is null or ${adAccount.scoredAt} < ${adAccount.lastSyncedAt})`))
    .orderBy(sql`${adAccount.scoredAt} asc nulls first`)
    .limit(ACCOUNTS_PER_TICK);
  await eachAlone("ads-sync: scoring an account", due, (account) =>
    scoreAccount(account.id, deps).catch(async (error) => {
      // Behind the others until its next sync, or the same few accounts would be tried first at every tick.
      await db.update(adAccount).set({ scoredAt: new Date() }).where(eq(adAccount.id, account.id));
      throw error;
    }), signal);
  return due.length;
}

/** A stored badge as the badges and reasons show it. */
export type AdScoreView = { badge: AdBadge; tired: boolean; reasons: ScoreReason[]; currency: string; windowDays: number; computedAt: Date };

/** The stored scores of these ads (ads without one have no badge). */
export async function scoresFor(adIds: string[]): Promise<Map<string, AdScoreView>> {
  if (!adIds.length) return new Map();
  const rows = await db
    .select({ adId: adScore.adId, badge: adScore.badge, tired: adScore.tired, reasons: adScore.reasons, currency: adAccount.currency, windowDays: adScore.windowDays, computedAt: adScore.computedAt })
    .from(adScore)
    .innerJoin(adAccount, eq(adAccount.id, adScore.adAccountId))
    .where(inArray(adScore.adId, [...new Set(adIds)]));
  return new Map(rows.map(({ adId, ...view }) => [adId, view]));
}

export type WinnerRow = {
  adId: string;
  name: string;
  image: "media" | "thumbnail" | null;
  accountId: string;
  accountName: string;
  currency: string;
  cpl: number | null;
  baselineCpl: number | null;
  cpq: number | null;
  baselineCpq: number | null;
  leads: number;
  qualified: number;
  frequency: number | null;
  tired: boolean;
  reasons: ScoreReason[];
};

const numOrNull = (v: string | null) => (v === null ? null : Number(v));

/**
 * Winner ads of tracked accounts (one account or all), most improved against their account first. The team's window
 * reads the stored scores; another window is judged now from stored figures (frequency from the last reach reading).
 */
export async function winners(filters: { accountId: string | null; includeTired: boolean; windowDays: ScoreRules["windowDays"] }, now = new Date()): Promise<WinnerRow[]> {
  const rules = await scoreRules();
  const accounts = await db
    .select({ id: adAccount.id, name: adAccount.name, currency: adAccount.currency, timeZone: adAccount.timeZone })
    .from(adAccount)
    .where(and(eq(adAccount.tracked, true), filters.accountId ? eq(adAccount.id, filters.accountId) : undefined));
  if (!accounts.length) return [];
  type Found = Omit<WinnerRow, "name" | "image" | "accountName" | "currency">;
  let found: Found[];
  if (filters.windowDays === rules.windowDays) {
    const rows = await db
      .select()
      .from(adScore)
      .where(and(eq(adScore.badge, "winner"), inArray(adScore.adAccountId, accounts.map((a) => a.id))));
    found = rows.map((r) => ({
      adId: r.adId,
      accountId: r.adAccountId,
      cpl: numOrNull(r.cpl),
      baselineCpl: numOrNull(r.baselineCpl),
      cpq: numOrNull(r.cpq),
      baselineCpq: numOrNull(r.baselineCpq),
      leads: r.leads,
      qualified: r.qualified,
      frequency: numOrNull(r.frequency),
      tired: r.tired,
      reasons: r.reasons,
    }));
  } else {
    const live = { ...rules, windowDays: filters.windowDays };
    const scored = await Promise.all(
      accounts.map(async (account) => {
        const stored = await db.select().from(adWindow).where(eq(adWindow.adAccountId, account.id));
        const reach = Object.fromEntries(stored.map((r) => [r.adId, { reach: r.reach, impressions: r.impressions }]));
        const { baseline, ads } = await computeScores(account, live, syncWindow(account.timeZone, now).until, reach);
        return ads.filter((a) => a.badge === "winner").map((a) => ({ ...a, accountId: account.id, baselineCpl: baseline.cpl, baselineCpq: baseline.cpq }));
      }),
    );
    found = scored.flat();
  }
  found = found.filter((r) => filters.includeTired || !r.tired);
  if (!found.length) return [];
  const info = await db
    .select({ id: ad.id, name: ad.name, hasThumbnail: sql<boolean>`${ad.thumbnail} is not null`, hasMedia: sql<boolean>`exists (select 1 from ad_media m where m.ad_id = ${ad.id} and m.position = 0)` })
    .from(ad)
    .where(inArray(ad.id, found.map((r) => r.adId)));
  const ads = new Map(info.map((r) => [r.id, r]));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  return found
    .map((r) => {
      const a = ads.get(r.adId);
      const account = byId.get(r.accountId);
      return { ...r, name: a?.name ?? r.adId, image: a?.hasMedia ? ("media" as const) : a?.hasThumbnail ? ("thumbnail" as const) : null, accountName: account?.name ?? r.accountId, currency: account?.currency ?? "" };
    })
    .sort((x, y) => improvement(y) - improvement(x) || y.leads - x.leads || x.adId.localeCompare(y.adId));
}
