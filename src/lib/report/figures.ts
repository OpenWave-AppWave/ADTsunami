import { createFormatter, createTranslator } from "next-intl";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import type { BreakdownSegment, ReportTemplate } from "@/db/schema";
import type { ChangeT } from "@/lib/ad-change-text";
import type { ScoreRules } from "@/lib/ad-score-rules";
import { reasonText } from "@/lib/ad-score-text";
import { judgeSegments } from "@/lib/ad-verdict";
import type { AnalysisPanel, PanelFigure } from "@/lib/analysis-panel";
import { attentionText, causeText, summaryText } from "@/lib/analysis-panel-text";
import type { Locale } from "@/lib/locale";
import { lackingDays, weekly } from "@/lib/trend-weeks";
import { MAX_ROWS, type ReportData } from "./data";

export const DIMENSIONS = ["placement", "age", "gender"] as const;
type Dimension = (typeof DIMENSIONS)[number];

type Segment = { key: string; spend: number; results: number | null; costPerResult: number | null; enough: boolean };
/**
 * What a report keeps of its period (`report.frozen`): numbers, the names of campaigns and ads and the ads' pictures, in no language, so that
 * either template can be made in either language from the same figures. Nothing in it is about a person: leads are counts.
 */
export type Frozen = {
  panel: AnalysisPanel;
  live: Record<"reach" | "frequency" | "uniqueOutboundCtr" | "roasPurchases", PanelFigure>;
  /** Null: Meta did not say. */
  segments: Record<Dimension, Segment[] | null>;
  /** The splits where Meta counted results of different kinds (`MIXED`): their segments have none. */
  resultsMixed?: Dimension[];
  /** The ads' pictures as whoever approves the report sees them, by ad id, in base64; absent from reports drafted before they were kept. */
  pictures?: Record<string, string>;
};

/** Meta's segments as a report prints them, the largest spend first. */
export const frozenSegments = (segments: BreakdownSegment[], rules: ScoreRules, mixed = false): Segment[] =>
  judgeSegments(segments, rules)
    .map(({ key, spend, results, costPerResult, lane, unnamed = false }) => ({ key, spend, results, costPerResult, enough: mixed || unnamed || lane !== "unknown" }))
    .sort((a, b) => b.spend - a.spend);

const total = (values: (number | null)[]) => (values.includes(null) ? null : values.reduce<number>((all, v) => all + (v ?? 0), 0));
function seriesOf(points: ReportData["series"]["points"]): ReportData["series"] {
  if (!weekly(points.length)) return { unit: "day", points };
  const first = 7 - lackingDays(points.length);
  const weeks = Array.from({ length: Math.ceil(points.length / 7) }, (_, i) => points.slice(Math.max(0, first + (i - 1) * 7), first + i * 7));
  return { unit: "week", points: weeks.map((days) => ({ date: days[0].date, spend: total(days.map((d) => d.spend)), leads: total(days.map((d) => d.leads)) })) };
}

export type ReportChoice = { template: ReportTemplate; locale: Locale; comment: string };
// A count of 0 where some leads may be missing says nothing.
const counted = (value: number | null, unread: boolean) => (unread && value === 0 ? null : value);

/** The words of a comment as paragraphs. */
export const paragraphs = (comment: string) => comment.split(/\n+/).map((p) => p.trim()).filter(Boolean);

/**
 * Frozen figures as one report. It fills in what the team reads for either template: `shownIn` alone decides what a
 * client's report keeps.
 */
export function reportData({ panel, live, segments, resultsMixed = [], pictures = {} }: Frozen, { template, locale, comment }: ReportChoice, brand: ReportData["brand"] = { logo: null, color: null }): ReportData {
  const t = createTranslator({ locale, messages: locale === "pl" ? pl : en }) as unknown as ChangeT;
  const format = createFormatter({ locale, timeZone: "UTC" });
  const { currency } = panel.account;
  const compared = panel.whole.before;
  const unread = panel.unread !== null;
  const known = Object.fromEntries((["leads", "qualified", "won", "revenue"] as const).map((name) => [name, { ...panel.headline[name], value: counted(panel.headline[name].value, unread) }])) as Pick<AnalysisPanel["headline"], "leads" | "qualified" | "won" | "revenue">;
  const headline = { ...panel.headline, ...known, ...live };
  const within = (namespace: string): ChangeT => (key, values) => t(`${namespace}.${key}`, values);
  const say = { t: within("analysis"), format, currency };
  const ads = (list: AnalysisPanel["bestAds"]) => list.map((a) => ({ name: a.name, campaign: a.campaign, spend: a.spend, leads: a.leads, cpl: a.cpl, picture: pictures[a.id] ? Buffer.from(pictures[a.id], "base64") : null, verdict: a.verdict }));
  return {
    template,
    locale,
    account: { name: panel.account.name, currency },
    period: panel.period,
    previous: panel.previous,
    leadsMissing: unread ? "now" : panel.leadsComplete ? null : "before",
    compared,
    untilNow: compared && panel.untilNow,
    tooEarly: compared && panel.tooEarly,
    headline: panel.tooEarly ? (Object.fromEntries(Object.entries(headline).map(([name, figure]) => [name, { ...figure, change: null }])) as typeof headline) : headline,
    // Days without a lead are not known to be so when none of the period is.
    series: seriesOf(known.leads.value === null ? panel.series.points.map((p) => ({ ...p, leads: null })) : panel.series.points),
    // Read later than today: the panel's own sentence says "today".
    summary: panel.summary.state === "tooEarly" ? t("report.tooEarly", { count: panel.summary.figures.leads.now, countBefore: panel.summary.figures.leads.before }) : [summaryText(say, panel.summary), causeText(say, panel.summary)].filter(Boolean).join(" "),
    comment: paragraphs(comment),
    campaigns: panel.campaigns.map(({ why, ...c }) => {
      const otherGoal = why === "otherGoal";
      const blind = otherGoal || why === "leadsUnread";
      return { ...c, leads: counted(c.leads, blind), cpl: otherGoal ? null : c.cpl, qualified: counted(c.qualified, blind), won: counted(c.won, blind), otherGoal, verdict: blind ? null : c.verdict };
    }),
    bestAds: ads(panel.bestAds),
    weakestAds: ads(panel.weakestAds),
    segments,
    resultsMixed,
    otherSpend: panel.otherSpend,
    funnel: panel.funnel.map(({ step, count, rate, of, change, worst }) => ({ step, count, rate, of, change: panel.tooEarly ? null : change, worst: worst && !panel.tooEarly })),
    attention: panel.attention.map((a) => ({ name: a.name, why: a.kind === "tired" ? a.reasons.map((r) => reasonText({ t: within("scores.reasons"), format, currency }, r)).join(". ") : attentionText(say, a) })),
    changedAds: panel.changedAds,
    brand,
  };
}

/** The ads whose pictures a report shows. */
export const picturedAds = ({ panel }: Frozen, template: ReportTemplate) => [...new Set([panel.bestAds, template === "team" ? panel.weakestAds : []].flatMap((list) => list.slice(0, MAX_ROWS.ads).map((a) => a.id)))];
