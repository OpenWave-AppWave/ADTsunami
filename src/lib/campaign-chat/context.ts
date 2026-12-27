import { and, eq, exists, sql } from "drizzle-orm";
import { ad, adAccount, adMedia, type AdObject, adset, campaign } from "@/db/schema";
import { adAnalysis, type AnalysisLevel, type AnalysisRow, judgingOf, parseAnalysisFilters, RATIOS } from "@/lib/ad-analysis";
import { shownState } from "@/lib/ad-change-text";
import { campaignForPage, changeHistory } from "@/lib/ad-changes";
import { storedCreative } from "@/lib/ad-preview";
import { mediaFor } from "@/lib/ad-previews";
import { scoreRules } from "@/lib/ad-scores";
import { db } from "@/lib/db";
import { imageSize, sniffImage, withoutMetadata } from "@/lib/image-metadata";
import { metaAmountToMajor } from "@/lib/meta-currency";
import { localTime } from "@/lib/report-period";
import type { Period } from "@/lib/stats";
import { toStorable } from "@/lib/storable";
import { type Refs, visible } from "./answer";

// Feature 033: what the AI is shown of a campaign. Every figure is one the analysis shows (`adAnalysis`), as its page rounds
// it, under a short name that `prompt.ts` explains; what the app does not know is the word "unknown". What is the same for
// all is said once, because every character is paid for. Never anything of a lead or the name of a member.

/** All of the data, in characters. The ads that spent least stay out, and are counted. */
export const MAX_CONTEXT = 60_000;
const PICTURES = 4;
// Claude takes 10 MB of base64 and 8,000 px a side; some of those who host it take 5 MB.
const MAX_PICTURE = (5 * 1024 * 1024 * 3) / 4;
const MAX_SIDE = 8000;
const CHANGES = 20;
/** The ads that spent most have their whole texts, the others only how they begin. */
const WHOLE_TEXTS = 8;
/** This many ads that spent nothing are named, more are only counted. */
const NAMED = 8;

const UNKNOWN = "unknown";

type Key = keyof AnalysisRow & (keyof typeof RATIOS | "spend" | "impressions" | "linkClicks" | "landingPageViews" | "results" | "leads" | "qualified" | "won" | "revenue" | "videoPlays" | "outboundClicks" | "purchases" | "purchaseValue");
/** What each figure is called (`prompt.ts` says what it means), and how the analysis shows it. */
export const FIGURES: [string, Key, "count" | "money" | "percent"][] = [
  ["spend", "spend", "money"], ["impr", "impressions", "count"], ["cpm", "cpm", "money"],
  ["clicks", "linkClicks", "count"], ["ctr", "linkCtr", "percent"], ["cpc", "costPerLinkClick", "money"],
  ["views", "landingPageViews", "count"], ["cpv", "costPerLandingPageView", "money"],
  ["res", "results", "count"], ["cpr", "costPerResult", "money"],
  ["leads", "leads", "count"], ["cpl", "cpl", "money"], ["qual", "qualified", "count"], ["cpq", "costPerQualified", "money"],
  ["won", "won", "count"], ["cpw", "cac", "money"], ["rev", "revenue", "money"], ["roas", "roasLeads", "count"],
  ["hook", "hookRate", "percent"], ["hold", "holdRate", "percent"], ["out", "outboundClicks", "count"],
  ["buys", "purchases", "count"], ["buyValue", "purchaseValue", "money"], ["buyRoas", "roasMeta", "count"],
];
const OF_LEADS: string[] = ["leads", "qualified", "won", "revenue"];
const VERDICTS = { scale: "scale", watch: "watch", stop: "stop", unknown: "not judged" } as const;

/** Decimals of an amount as the page shows it. */
const decimalsOf = (currency: string) => new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;

/**
 * A row's figures. `unread`: some of its leads may not have reached the app; `gap`: days of the period are missing. A zero
 * that may only be a lack of data is no zero. One with nothing to divide by (no lead, so no cost of one) is left out.
 */
export function figuresOf(row: AnalysisRow, { unread, gap, decimals }: { unread: boolean; gap: boolean; decimals: number }) {
  const lacking = (key: string) => (OF_LEADS.includes(key) ? unread || row.otherGoal : gap);
  const said = (key: Key, kind: (typeof FIGURES)[number][2]) => {
    const value = row[key];
    const [amount, by] = key in RATIOS ? RATIOS[key as keyof typeof RATIOS] : [key as keyof AnalysisRow, null];
    // Only a film is watched.
    if (value === null && key.endsWith("Rate") && row.format !== "video") return null;
    if (value === null) return by !== null && row[by] === 0 && row[amount] !== null && !lacking(by) ? null : UNKNOWN;
    if (value === 0 && lacking(amount)) return UNKNOWN;
    return kind === "percent" ? Number((Number(value.toFixed(4)) * 100).toFixed(2)) : Number(value.toFixed(kind === "money" ? decimals : 2));
  };
  return {
    ...Object.fromEntries(FIGURES.flatMap(([name, key, kind]) => { const value = said(key, kind); return value === null ? [] : [[name, value]]; })),
    ...(row.resultType && { resType: row.resultType }),
    ...(row.otherGoal ? { leadsNote: "elsewhere" } : unread ? { leadsNote: "maybe more" } : {}),
    verdict: VERDICTS[row.verdict.lane],
    // What each reason compares is in the figures and at the top already.
    why: row.verdict.reasons.map((reason) => (reason.kind === "changed" ? `changed ${reason.on}` : reason.kind)).join(", "),
  };
}

const short = (value: string, max: number) => {
  const seen = visible(value);
  return seen.length > max ? `${toStorable(seen, max)}…` : seen;
};
/** A name on one line, as long as any screen shows. */
const nameOf = (value: string | null, id: string) => short((value ?? id).replace(/\s+/g, " "), 200);

/** JSON that cannot end the block it stands in, whatever a name says. */
const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

type Held = { dailyBudget: string | null; lifetimeBudget: string | null };
type Source = Held & { id: string; name: string; ownStatus: string | null; effectiveStatus: string | null };
export type Sources = {
  now: Date;
  account: { id: string; currency: string; timeZone: string; syncedAt: Date | null };
  period: Period;
  campaign: Held & { id: string; name: string; status: string | null; objective: string | null; changedAt: Date | null };
  adsets: (Source & { endTime: Date | null; changedAt: Date | null })[];
  ads: (Omit<Source, keyof Held> & { adsetId: string | null; creative: ReturnType<typeof storedCreative>; changedAt: Date | null; picture: boolean })[];
  analysis: Record<AnalysisLevel, AnalysisRow[]>;
  judging: Awaited<ReturnType<typeof judgingOf>>;
  basis: Awaited<ReturnType<typeof adAnalysis>>["basis"];
  changes: Pick<Awaited<ReturnType<typeof changeHistory>>[number], "objectType" | "objectId" | "objectName" | "field" | "before" | "after" | "currency" | "state" | "errorCode" | "requestedAt" | "actor">[];
  /** The main pictures of the ads that spent most, by ad; null for one that cannot be sent. */
  pictures: Map<string, { type: string; data: string } | null>;
};

/** Most spend first, then the ones without any, those switched on before the others. */
function ranked<T extends { id: string; ownStatus: string | null }>(objects: T[], rows: AnalysisRow[], bare: (id: string, name: string) => T): { object: T; row: AnalysisRow | null }[] {
  const known = new Map(objects.map((o) => [o.id, o]));
  const seen = new Set(rows.map((r) => r.key));
  const rest = objects.filter((o) => !seen.has(o.id) && o.ownStatus !== "archived" && o.ownStatus !== "deleted");
  // The analysis also has what Meta no longer lists.
  return [...rows.map((row) => ({ object: known.get(row.key) ?? bare(row.key, row.name), row })), ...rest.sort((a, b) => Number(b.ownStatus === "active") - Number(a.ownStatus === "active")).map((object) => ({ object, row: null }))];
}
const bareAdset = (id: string, name: string): Sources["adsets"][number] => ({ id, name, ownStatus: null, effectiveStatus: null, dailyBudget: null, lifetimeBudget: null, endTime: null, changedAt: null });
const bareAd = (id: string, name: string): Sources["ads"][number] => ({ id, name, adsetId: null, ownStatus: null, effectiveStatus: null, creative: null, changedAt: null, picture: false });

const SWITCHES: Record<string, string> = { active: "on", with_issues: "on", paused: "off" };
const switchOf = (status: string | null) => (status === null ? UNKNOWN : (SWITCHES[status] ?? status));
const budgetOf = ({ dailyBudget, lifetimeBudget }: Held) => (dailyBudget ? { dailyBudget: Number(dailyBudget) } : lifetimeBudget ? { lifetimeBudget: Number(lifetimeBudget) } : {});

type Item = Record<string, unknown>;
/** Takes out of `items` what all of them say the same of `keys`: that is said once. */
function common(items: Item[], keys: string[]): Item {
  const same = keys.filter((key) => items.length > 1 && items[0][key] !== undefined && items.every((item) => item[key] === items[0][key]));
  const once = Object.fromEntries(same.map((key) => [key, items[0][key]]));
  for (const item of items) for (const key of same) delete item[key];
  return once;
}

/** What the ads say. A text that an earlier ad has as well is named by that ad: `=a1`. */
function textsOf() {
  const first = new Map<string, string>();
  return (creative: Sources["ads"][number]["creative"], ref: string, whole: boolean): Item => {
    if (!creative) return { text: UNKNOWN };
    const { format, title, body, description, cta, cards, bodies, titles } = creative;
    const once = (field: string, value: string | null, max: number) => {
      const holder = first.get(`${field} ${value}`);
      if (value && !holder) first.set(`${field} ${value}`, ref);
      return value && holder && value.length > 10 ? `=${holder}` : value && short(value, max);
    };
    const others = (values: string[], than: string | null) => values.filter((v) => v !== than).slice(0, 3).map((v) => short(v, 300));
    const said = {
      format, button: cta, head: once("head", title, whole ? 300 : 150), text: once("text", body, whole ? 1500 : 150),
      ...(whole && { desc: once("desc", description, 300), otherTexts: others(bodies, body), otherHeads: others(titles, title), cards: cards.slice(0, 5).flatMap((c) => (c.title ? [short(c.title, 200)] : [])) }),
    };
    return Object.fromEntries(Object.entries(said).filter(([, v]) => v && v.length > 0));
  };
}

/** Meta's own word for the state, where it is another than the switch says. */
const metaOf = (own: string | null, effective: string | null) => ((own === "active" && effective === "ACTIVE") || (own === "paused" && effective === "PAUSED") ? {} : { meta: effective ?? UNKNOWN });

/** The hour the figures are from, as the account's clock shows it. */
export function hourOf(at: Date | null, timeZone: string) {
  if (!at) return UNKNOWN;
  const { date, hour } = localTime(at, timeZone);
  return `${date} ${String(hour).padStart(2, "0")}:00`;
}

/** The data block, and which object each short name in it stands for. Only an object that is in it has one. */
export function buildContext(s: Sources): { data: string; refs: Refs } {
  const { currency, timeZone, syncedAt } = s.account;
  const { known, gap, target, accountCpq } = s.judging;
  const dayOf = (at: Date) => localTime(at, timeZone).date;
  const decimals = decimalsOf(currency);
  const amount = (value: number) => Number(value.toFixed(decimals));
  const figures = (level: AnalysisLevel, row: AnalysisRow | null): Item => (row ? figuresOf(row, { unread: known.unknown[level].has(row.key), gap: gap !== null, decimals }) : { spend: gap ? UNKNOWN : 0 });
  const refs = new Map<string, { type: AdObject; id: string }>([["c", { type: "campaign", id: s.campaign.id }]]);
  const names = new Map([[s.campaign.id, "c"]]);

  const sets = ranked(s.adsets, s.analysis.adset, bareAdset);
  const ranking = ranked(s.ads, s.analysis.ad, bareAd);
  const ads = ranking.filter(({ row }) => row && (row.spend > 0 || row.leads > 0));
  const idle = ranking.filter((one) => !ads.includes(one)).map(({ object }) => ({ name: nameOf(object.name, object.id), switch: switchOf(object.ownStatus) }));
  const held = budgetOf(s.campaign);
  const adsetItems = sets.map(({ object, row }, i) => ({
    id: object.id,
    item: { ref: `s${i + 1}`, name: nameOf(object.name, object.id), switch: switchOf(object.ownStatus), ...metaOf(object.ownStatus, object.effectiveStatus), ...budgetOf(object), ...(object.endTime && { ends: dayOf(object.endTime) }), ...figures("adset", row) },
  }));
  // What was changed here, and what the sync found changed in Meta itself.
  const inMeta = [{ type: "campaign", ...s.campaign }, ...s.adsets.map((o) => ({ type: "adset", ...o })), ...s.ads.map((o) => ({ type: "ad", ...o }))].flatMap(({ type, id, name, changedAt }) =>
    changedAt ? [{ at: changedAt, type, id, name, by: "in Meta", what: "switch or budget" }] : [],
  );
  const here = s.changes.flatMap((c) => {
    const state = shownState(c);
    if (state === "failed") return [];
    const major = (units: string) => (/^\d+$/.test(units) ? Number(metaAmountToMajor(BigInt(units), c.currency ?? currency)) : units);
    const values = c.field === "status" ? { from: c.before, to: c.after } : c.field === "daily_budget" || c.field === "lifetime_budget" ? { from: major(c.before), to: major(c.after) } : {};
    return [{ at: c.requestedAt, type: c.objectType, id: c.objectId, name: c.objectName, by: c.actor === "autopilot" ? "autopilot" : "somebody from the team", what: c.field.replace("_", " "), ...values, ...(state !== "applied" && { outcome: state }) }];
  });

  const whole: Item = { ref: "c", name: nameOf(s.campaign.name, s.campaign.id), switch: switchOf(s.campaign.status), objective: s.campaign.objective ?? UNKNOWN, ...(Object.keys(held).length ? held : { budget: s.adsets.some((o) => Object.keys(budgetOf(o)).length) ? "held by the ad sets" : UNKNOWN }), ...figures("campaign", s.analysis.campaign[0] ?? null) };
  const shows = textsOf();
  const adItems = ads.map(({ object, row }, i) => {
    const ref = `a${i + 1}`;
    // Its ad set's short name comes once it is known which ones are listed.
    const item: Item & { ref: string } = { ref, set: object.adsetId ?? UNKNOWN, name: nameOf(object.name, object.id), switch: switchOf(object.ownStatus), ...metaOf(object.ownStatus, object.effectiveStatus), ...figures("ad", row), ...shows(object.creative, ref, i < WHOLE_TEXTS), ...(s.pictures.get(object.id) ? { picture: "attached" } : !object.picture ? { picture: "none stored" } : s.pictures.has(object.id) && { picture: "not usable" }) };
    return { id: object.id, item };
  });
  // Known of nothing in the campaign: said once. Known of some, "unknown" stays with each of the others.
  const rows = [whole, ...adsetItems.map((o) => o.item), ...adItems.map((o) => o.item)] as Item[];
  const counted = rows.filter((r) => r.impr !== undefined);
  const unknownOfAll = FIGURES.map(([name]) => name).filter((name) => counted.length > 0 && counted.every((r) => r[name] === UNKNOWN));
  for (const row of rows) for (const name of unknownOfAll) delete row[name];
  const everything = common(rows.filter((r) => r.resType !== undefined), ["resType"]);
  const learning = [...s.analysis.campaign, ...s.analysis.adset, ...s.analysis.ad].flatMap((r) => r.verdict.reasons).find((reason) => reason.kind === "learning");

  const head = {
    now: dayOf(s.now),
    period: s.period,
    figuresReadAt: hourOf(syncedAt, timeZone),
    ...(gap && { missingDays: gap === "start" ? "the first days of the period were never read: sums are of the later ones only" : "the last days of the period were not read yet: sums are of the earlier ones only" }),
    ...(known.unread && { leadsNotKnown: { ofAdsInTheAccount: known.unread.ads, because: known.unread.why } }),
    currency,
    timeZone,
    judgedBy: { what: { campaign: "the campaign's own maximum cost of a lead", target: "the account's target cost of a lead", average: "the account's average cost of a lead in the period" }[s.basis.kind], costPerLead: s.basis.cpl === null ? UNKNOWN : amount(s.basis.cpl) },
    accountTargetCostPerLead: target === null ? "not set" : amount(target),
    accountCostPerQualified: accountCpq === null ? UNKNOWN : amount(accountCpq),
    ...(learning && { tooEarlyUnder: { leads: learning.minLeads, orSpend: learning.minSpend === null ? UNKNOWN : amount(learning.minSpend) } }),
    ...(unknownOfAll.length && { unknownOfAll }),
    ...everything,
    campaign: whole,
    everyAd: common(adItems.map((o) => o.item), ["format", "button", "leadsNote", "picture"]),
    ...(idle.length && { adsWithoutSpend: { count: idle.length, switchedOn: idle.filter((o) => o.switch === "on").length, spend: gap ? UNKNOWN : 0, ...(idle.length <= NAMED && { ads: idle }) } }),
  };
  // The rest is for the counts and names of the lists.
  let room = MAX_CONTEXT - json(head).length - 200;
  const fitting = <T extends { id: string; item: { ref: string } }>(items: T[], type: AdObject, share: number) => {
    let left = Math.floor(room * share);
    const kept: T["item"][] = [];
    for (const { id, item } of items) {
      const size = json(item).length + 1;
      if (size > left) break;
      left -= size;
      room -= size;
      kept.push(item);
      refs.set(item.ref, { type, id });
      names.set(id, item.ref);
    }
    return kept;
  };
  const changes = [...inMeta, ...here].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, CHANGES);
  room -= changes.reduce((sum, c) => sum + json(c).length + 1, 0);
  const adSets = fitting(adsetItems, "adset", 0.5);
  for (const { item } of adItems) if (item.set !== UNKNOWN) item.set = names.get(String(item.set)) ?? "left out";
  const kept = fitting(adItems, "ad", 1);
  const lastChanges = changes.map(({ at, type, id, name, ...rest }) => ({ day: dayOf(at), object: names.get(id) ?? `${type}: ${nameOf(name, id)}`, ...rest }));
  return { data: json({ ...head, adSets, adSetsLeftOut: adsetItems.length - adSets.length, ads: kept, adsLeftOut: adItems.length - kept.length, lastChanges }), refs };
}

async function pictureOf(adId: string) {
  const found = await mediaFor(adId, 0);
  // Claude refuses the whole question when a picture is damaged or not what it is said to be.
  const type = found && sniffImage(found.bytes);
  const bytes = type && withoutMetadata(found.bytes, type);
  if (!bytes || bytes.length > MAX_PICTURE) return null;
  const size = type === "image/webp" ? null : imageSize(bytes, type);
  return size && Math.max(size.width, size.height) > MAX_SIDE ? null : { type, data: bytes.toString("base64") };
}

/** Everything the AI is shown of a campaign over a period; null when the team no longer has it. */
export async function readSources(campaignId: string, period: Period, now = new Date()): Promise<Sources | null> {
  const found = await campaignForPage(campaignId);
  if (!found) return null;
  const account = { id: found.adAccountId, timeZone: found.timeZone };
  const [judging, rules] = await Promise.all([judgingOf(account, period, undefined, now), scoreRules()]);
  const { date: today } = localTime(now, found.timeZone);
  const of = (level: AnalysisLevel) => adAnalysis(account, { ...parseAnalysisFilters({ level, campaign: campaignId }, today, null), period }, rules, judging);
  const [[more], adsets, ads, byCampaign, byAdset, byAd, changes] = await Promise.all([
    db.select({ objective: campaign.objective, changedAt: campaign.changedAt, syncedAt: adAccount.lastSyncedAt }).from(campaign).innerJoin(adAccount, eq(adAccount.id, campaign.adAccountId)).where(eq(campaign.id, campaignId)),
    db.select({ id: adset.id, name: adset.name, ownStatus: adset.ownStatus, effectiveStatus: adset.effectiveStatus, dailyBudget: adset.dailyBudget, lifetimeBudget: adset.lifetimeBudget, endTime: adset.endTime, changedAt: adset.changedAt }).from(adset).where(eq(adset.campaignId, campaignId)).orderBy(adset.name, adset.id),
    db.select({ id: ad.id, name: sql<string>`coalesce(${ad.name}, ${ad.id})`, adsetId: ad.adsetId, ownStatus: ad.ownStatus, effectiveStatus: ad.effectiveStatus, creative: ad.creative, changedAt: ad.changedAt, picture: sql<boolean>`${exists(db.select({ one: sql`1` }).from(adMedia).where(and(eq(adMedia.adId, ad.id), eq(adMedia.position, 0))))}` }).from(ad).where(eq(ad.campaignId, campaignId)).orderBy(ad.name, ad.id),
    of("campaign"),
    of("adset"),
    of("ad"),
    changeHistory({ campaignId }, CHANGES),
  ]);
  if (!more) return null;
  const sources: Sources = {
    now,
    account: { ...account, currency: found.currency, syncedAt: more.syncedAt },
    period,
    campaign: { ...found, objective: more.objective, changedAt: more.changedAt },
    adsets,
    ads: ads.map((o) => ({ ...o, creative: storedCreative(o.creative) })),
    analysis: { campaign: byCampaign.rows, adset: byAdset.rows, ad: byAd.rows },
    judging,
    basis: byCampaign.basis,
    changes,
    pictures: new Map(),
  };
  for (const { key } of byAd.rows.filter((r) => r.spend > 0).slice(0, PICTURES)) sources.pictures.set(key, await pictureOf(key));
  return sources;
}
