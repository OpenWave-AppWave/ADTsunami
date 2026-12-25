import { sql } from "drizzle-orm";
import { otherObjective } from "@/lib/counted";
import { db } from "@/lib/db";
import { FORM_FRESH_MS, readCursor } from "@/lib/lead-cursors";
import { addDays } from "@/lib/report-period";
import type { Tx } from "@/lib/team";

// The one place that says whether the leads of an ad are known. "We do not know" is not "none": what is judged by the
// number or the cost of leads (proposals, verdicts, scores, averages, the digest, autopilot) asks here first.

/**
 * Why the leads of an ad are not known: the connection may not read leads; not those of its Page; its form is not known or
 * was not read whole lately; or Meta counts more of them than we hold.
 */
const WHY = ["permission", "pages", "forms", "missing"] as const;
/** What a member is told: the gravest reason, the Pages it is about and how many ads wait. */
export type LeadsUnread = { why: (typeof WHY)[number]; pages: string[]; ads: number };

type Level = "ad" | "adset" | "campaign";
type Held = Record<Level, Set<string>>;
export type LeadKnowledge = {
  /** Ads whose leads come in on a website, in a chat or by phone, never through a form; and what contains them. */
  elsewhere: Held;
  /** Campaigns with such ads alone. */
  elsewhereOnly: Set<string>;
  /** Ads whose leads are not known; and what contains them. */
  unknown: Held;
  /** Every ad of both: `forLeads` without them is what a judgment may rest on. */
  unsure: string[];
  unread: LeadsUnread | null;
  /** With `earlier`: the ads of both kinds in this period or since that day. */
  sinceEarlier: Record<"elsewhere" | "unknown", Set<string>>;
};

const held = (): Held => ({ ad: new Set(), adset: new Set(), campaign: new Set() });

// A creative is read again every day; one older than this says nothing about the form an ad opens now.
const CREATIVE_FRESH_MS = 48 * 60 * 60_000;
// Results Meta counts anywhere but on its own forms, and the buttons and addresses of ads that lead there. An ad that
// opens a form may still count something else as its result (link clicks): its leads come in here all the same.
// shortcut: an ad for a website and a form whose leads Meta reports as one number always counts more than we hold: it stays unknown.
const ELSEWHERE = ["offsite%", "%pixel%", "%messaging%", "click_to_call%"];
const CHATS = ["MESSAGE_PAGE", "INSTAGRAM_MESSAGE", "WHATSAPP_MESSAGE", "CALL_NOW"];
const META_LINK = "^https?://([^/]*\\.)?(fb\\.me|fb\\.com|facebook\\.com|instagram\\.com)([/?#]|$)";
const list = (values: string[]) => sql`${sql.param(values)}::text[]`;

/**
 * What is known of the leads of every ad that spent in the period, per ad account. An ad's leads are known when its
 * creative is, every form it opens (or its leads of the last 30 days came through: all we have of an ad made from a post, and no word
 * on one that leads to a website or a chat now)
 * was read whole up to now, or up to two days after the ad last spent, and Meta counts no more leads of it than we hold,
 * over the period and its last 7, 14 and 30 days. A form deleted at Meta was read up to its end when that was within the hour
 * before it was missed; that is taken only for an ad that is off, of an account whose leads were stored by then.
 * `strict` (autopilot): every form read whole within the hour, also of ads that stopped, and an ad counts as one for a
 * website only once Meta counted a result there, not by its link.
 * `earlier`: the first day of the period right before, for a comparison: one read says of both what is known (`sinceEarlier`).
 */
export async function leadKnowledge(accountIds: string[], { since, until }: { since: string; until: string }, { tx = db, now = new Date(), strict = false, earlier }: { tx?: Tx | typeof db; now?: Date; strict?: boolean; earlier?: string } = {}): Promise<Map<string, LeadKnowledge>> {
  const known = new Map<string, LeadKnowledge>(accountIds.map((id) => [id, { elsewhere: held(), elsewhereOnly: new Set(), unknown: held(), unsure: [], unread: null, sinceEarlier: { elsewhere: new Set(), unknown: new Set() } }]));
  if (!accountIds.length) return known;
  const [native, zernio] = [await readCursor("leads_cursor_native", tx), await readCursor("leads_cursor_zernio", tx)];
  const latest = (a: Record<string, number> = {}, b: Record<string, number> = {}) => JSON.stringify(Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((form) => [form, Math.max(a[form] ?? 0, b[form] ?? 0)])));
  const day = sql`(l.created_time at time zone 'UTC' at time zone s.time_zone)::date`;
  const from = earlier ?? since;
  const lookback = [from, addDays(until, -29)].sort()[0];
  const { rows } = await tx.execute<{ account: string; ad: string; adset: string | null; campaign: string; state: "elsewhere" | "known" | (typeof WHY)[number]; page: string | null; is_now: boolean; missing_earlier: boolean }>(sql`
    with s as (
      select d.ad_account_id account, t.time_zone, t.connection_id, t.created_at, d.ad_id ad, max(d.adset_id) adset, max(d.campaign_id) campaign, max(d.day) last, bool_or(d.day >= ${since}) is_now
      from ad_day d join ad_account t on t.id = d.ad_account_id
      where d.ad_account_id = any(${list(accountIds)}) and d.day between ${from} and ${until} and (d.spend > 0 or d.results > 0)
        and not exists (select 1 from campaign g where g.id = d.campaign_id and ${otherObjective("g")})
      group by 1, 2, 3, 4, 5
    ), c as (
      select s.*, x.creative, coalesce(x.effective_status in ('PAUSED', 'ADSET_PAUSED', 'CAMPAIGN_PAUSED', 'DISAPPROVED', 'ARCHIVED', 'DELETED'), false) off, x.creative->>'pageId' page, x.creative->>'leadFormId' form, extract(epoch from x.creative_fetched_at at time zone 'UTC') * 1000 fetched,
        least(${now.getTime()}::numeric, extract(epoch from (s.last + 2)::timestamp at time zone s.time_zone) * 1000) up_to
      from s left join ad x on x.id = s.ad
    ), a as (
      select c.*, array(select distinct l.form_id from lead l where l.ad_id = c.ad and l.form_id is not null and l.created_time > to_timestamp(c.up_to / 1000) at time zone 'UTC' - interval '30 days') came_by,
        coalesce(c.creative->>'cta' = any(${list(CHATS)}), false) or coalesce(c.creative->>'linkUrl' !~* ${META_LINK}, false) away
      from c
    ), windows as (
      select distinct v.day from (values (${from}::date), (${since}::date), (${until}::date - 6), (${until}::date - 13), (${until}::date - 29)) v(day) where v.day >= ${since}::date or v.day = ${from}::date
    ), r as materialized (
      select d.ad_account_id account, d.ad_id ad, w.day, sum(d.results) results from ad_day d join windows w on d.day >= w.day
      where d.ad_account_id = any(${list(accountIds)}) and d.day between ${from} and ${until} and d.results > 0 and (d.result_type is null or (d.result_type like '%lead%' and not d.result_type like any(${list(ELSEWHERE)})))
      group by 1, 2, 3
    ), n as materialized (
      -- A lead may come in the day after Meta counted its ad's result.
      select l.ad_account_id account, l.ad_id ad, w.day, count(*) leads from lead l join ad_account s on s.id = l.ad_account_id join windows w on ${day} >= w.day
      where l.ad_account_id = any(${list(accountIds)}) and ${day} <= ${until}::date + 1 group by 1, 2, 3
    ), gone as (
      select r.account, r.ad, array_agg(r.day) missing from r left join n on n.account = r.account and n.ad = r.ad and n.day = r.day where r.results > coalesce(n.leads, 0) group by 1, 2
    ), judged as (
      select a.*,
        exists (select 1 from ad_day e where e.ad_id = a.ad and e.day between ${lookback} and ${until} and e.results > 0
          and (e.result_type like any(${list(ELSEWHERE)}) or (a.form is null and e.result_type not like '%lead%')))
          or (${!strict} and a.form is null and a.came_by = '{}' and a.away) elsewhere,
        a.creative is not null and (a.form is not null or (a.came_by <> '{}' and not a.away)) and coalesce(a.fetched, 0) >= a.up_to - ${CREATIVE_FRESH_MS}::numeric and not exists (
          select 1 from (
            select a.form where a.form is not null union select jsonb_array_elements_text(coalesce(a.creative->'otherFormIds', '[]'::jsonb))
            union select unnest(a.came_by)
          ) f(id)
          where coalesce((${latest(native?.readAt, zernio?.readAt)}::jsonb->>f.id)::numeric, 0) < ${strict ? sql`${now.getTime()}::numeric` : sql`a.up_to`} - ${FORM_FRESH_MS}::numeric
            and not coalesce((
              select a.off and a.last <= (e.at at time zone a.time_zone)::date and e.at >= a.created_at at time zone 'UTC'
              from (select to_timestamp((${latest(native?.ended, zernio?.ended)}::jsonb->>f.id)::numeric / 1000) at) e
            ), false)
        ) forms_read,
        coalesce(g.missing, '{}') missing
      from a left join gone g on g.account = a.account and g.ad = a.ad
    ), pages as (
      select c.id, c.kind = 'native' and c.lead_scopes_ok is false refused, p->>'id' page, p->>'name' name, (p->>'readable')::boolean readable
      from meta_connection c left join lateral jsonb_array_elements(coalesce(c.lead_pages, '[]'::jsonb)) p on true
    )
    select j.account, j.ad, j.adset, j.campaign, coalesce(nullif(p.name, ''), j.page) page,
      case when j.elsewhere then 'elsewhere' when j.forms_read then case when ${since}::date <= any(j.missing) then 'missing' else 'known' end
        when c.kind = 'native' and c.lead_scopes_ok is false then 'permission'
        when p.readable is false or (c.kind = 'native' and c.lead_pages is not null and j.page is not null and p.page is null) then 'pages'
        else 'forms' end state, j.is_now, ${from}::date = any(j.missing) missing_earlier
    from judged j left join meta_connection c on c.id = j.connection_id left join pages p on p.id = c.id and p.page = j.page
    order by j.account, j.ad`);
  for (const r of rows) {
    const k = known.get(r.account) as LeadKnowledge;
    if (r.state !== "known" || r.missing_earlier) k.sinceEarlier[r.state === "elsewhere" ? "elsewhere" : "unknown"].add(r.ad);
    if (r.state === "known" || !r.is_now) continue;
    const into = r.state === "elsewhere" ? k.elsewhere : k.unknown;
    into.ad.add(r.ad);
    if (r.adset) into.adset.add(r.adset);
    into.campaign.add(r.campaign);
    k.unsure.push(r.ad);
    if (r.state === "elsewhere") continue;
    k.unread ??= { why: r.state, pages: [], ads: 0 };
    k.unread.ads++;
    if (WHY.indexOf(r.state) < WHY.indexOf(k.unread.why)) k.unread = { ...k.unread, why: r.state, pages: [] };
    if (r.state === k.unread.why && r.state === "pages" && r.page && !k.unread.pages.includes(r.page)) k.unread.pages.push(r.page);
  }
  for (const [id, k] of known) {
    const others = new Set(rows.filter((r) => r.account === id && r.is_now && r.state !== "elsewhere").map((r) => r.campaign));
    for (const campaign of k.elsewhere.campaign) if (!others.has(campaign)) k.elsewhereOnly.add(campaign);
  }
  return known;
}

/** `leadKnowledge` of one account. */
export const leadsOf = async (accountId: string, period: { since: string; until: string }, options?: { tx?: Tx | typeof db; now?: Date; strict?: boolean; earlier?: string }): Promise<LeadKnowledge> => (await leadKnowledge([accountId], period, options)).get(accountId) as LeadKnowledge;
