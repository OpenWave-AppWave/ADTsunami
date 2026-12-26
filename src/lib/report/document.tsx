import { Fragment } from "react";
import { Document, Image, Page, Path, Rect, renderToBuffer, Svg, Text, View } from "@react-pdf/renderer";
import { type Lane, NOTABLE } from "@/lib/ad-verdict";
import { CoverBars, DayBars, Gauge } from "./chart";
import { MAX_ROWS, type ShownReport, type TeamReport } from "./data";
import { type Kit, kitOf } from "./kit";
import { Gap, heightOf, Lines } from "./lines";
import { segmentLabel } from "./segment-label";
import { COLOR, CONTENT, SHEET, SIZE, text } from "./style";
import { cell, type Column, headAndRow, restOf, Table } from "./table";
import { cut, fitted, loadFonts } from "./type";

/** A report longer than this is a mistake in what was asked for, not something to read. */
const MAX_PAGES = 30;

type Change = ShownReport["headline"]["spend"]["change"];
type Campaign = ShownReport["campaigns"][number] & Partial<TeamReport["campaigns"][number]>;
type Ad = ShownReport["bestAds"][number] & Partial<TeamReport["bestAds"][number]>;
type Segment = NonNullable<ShownReport["segments"]["age"]>[number];
type Better = "up" | "down" | null;

/** The longest line of prose. */
const PROSE = 440;
/** Three lines of it, which the library never parts, and the space under them. */
const AHEAD_OF_PROSE = 60;

/** A section's title with what must be read before it. It never stays alone at the bottom of a page: `ahead` is how much must fit under it. */
function Heading({ title, notes = [], ahead }: { title: string; notes?: (string | false)[]; ahead: number }) {
  return (
    <View wrap={false} minPresenceAhead={ahead} style={{ marginBottom: 10, gap: 3 }}>
      <Text style={text(SIZE.section, COLOR.ink, 500, 1.3)}>{title}</Text>
      {notes.map(
        (note) =>
          note && (
            <Lines key={note} width={PROSE} style={text(SIZE.table, COLOR.secondary)}>
              {note}
            </Lines>
          ),
      )}
    </View>
  );
}

/** A name or a sentence in a table, over as many lines as it takes. */
const words = (value: string, width: number, weight: 400 | 500 = 400) => (
  <Lines width={width} style={text(SIZE.table, COLOR.ink, weight)}>
    {value}
  </Lines>
);

/** A change as an arrow, a signed percentage and a word: the colour only repeats what the word says. */
function Delta({ k, change, better }: { k: Kit; change: Change; better: Better }) {
  const style = text(SIZE.label, COLOR.secondary);
  if (change === null || change === "new") return <Text style={style}>{k.t(`report.change.${change === null ? "none" : "new"}`)}</Text>;
  // One that rounds to 0% has no direction to show.
  if (!/[1-9]/.test(k.signed(change))) return <Text style={style}>{k.t("report.change.same")}</Text>;
  const good = better === null || Math.abs(change) < NOTABLE ? null : change > 0 === (better === "up");
  const color = good === null ? COLOR.secondary : good ? COLOR.success : COLOR.destructive;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
      <Svg width={7} height={7} viewBox="0 0 7 7">
        <Path d={change > 0 ? "M3.5 6.5 V1 M1 3.4 L3.5 0.9 L6 3.4" : "M3.5 0.5 V6 M1 3.6 L3.5 6.1 L6 3.6"} stroke={color} strokeWidth={1} fill="none" />
      </Svg>
      <Text style={{ ...style, color, fontWeight: 500 }}>{change >= 10 ? k.t("report.change.huge") : k.signed(change)}</Text>
      {good !== null && <Text style={{ ...style, color }}>{k.t(`report.change.${good ? "better" : "worse"}`)}</Text>}
    </View>
  );
}

const PRIMARY = ["spend", "leads", "cpl"] as const;
const SECONDARY = [
  ["qualified", "won", "revenue", "roasLeads"],
  ["roasPurchases", "reach", "frequency", "uniqueOutboundCtr"],
] as const;
/** Which way is good news; spend, reach and frequency are neither. */
const BETTER: Record<keyof ShownReport["headline"], Better> = { spend: null, leads: "up", cpl: "down", qualified: "up", won: "up", revenue: "up", roasLeads: "up", roasPurchases: "up", reach: null, frequency: null, uniqueOutboundCtr: "up" };

function Figure({ k, report, name, width, size }: { k: Kit; report: ShownReport; name: keyof ShownReport["headline"]; width: number; size: number }) {
  const { value, previous, change } = report.headline[name];
  const write = { spend: k.money, cpl: k.money, revenue: k.money, roasLeads: k.times, roasPurchases: k.times, uniqueOutboundCtr: (v: number | null) => k.percent(v, 2), leads: k.count, qualified: k.count, won: k.count, reach: k.count, frequency: k.count }[name];
  const shown = write(value);
  return (
    <View style={{ width }}>
      <Text style={text(SIZE.label, COLOR.secondary)}>{k.t(`report.figures.${name}`)}</Text>
      <View style={{ height: size * 1.35, justifyContent: "center" }}>
        <Text style={text(fitted(shown, width, [size, size * 0.8, size * 0.64, SIZE.table]), COLOR.ink, 400, 1.2)}>{shown}</Text>
      </View>
      {value === null ? <Text style={text(SIZE.label, COLOR.secondary)}>{k.t(name === "cpl" && report.headline.leads.value === 0 ? "report.noLeads" : "report.unknown")}</Text> : !report.tooEarly && <Delta k={k} change={change} better={BETTER[name]} />}
      {previous !== null && <Text style={text(SIZE.label, COLOR.muted)}>{k.t("report.before", { value: write(previous) })}</Text>}
    </View>
  );
}

function Headline({ k, report }: { k: Kit; report: ShownReport }) {
  const third = (CONTENT - 40) / 3;
  const quarter = (CONTENT - 48) / 4;
  return (
    <View style={{ gap: 18 }}>
      <View wrap={false} style={{ flexDirection: "row", gap: 20 }}>
        {PRIMARY.map((name) => (
          <Figure key={name} k={k} report={report} name={name} width={third} size={SIZE.figure} />
        ))}
      </View>
      {report.leadsMissing && <Text style={{ ...text(SIZE.table, COLOR.warning), backgroundColor: COLOR.warningBg, paddingVertical: 7, paddingHorizontal: 10 }}>{k.t(report.leadsMissing === "now" ? "report.leadsMayMiss" : "analysis.notComparedBefore")}</Text>}
      {SECONDARY.map((row) => (
        <View key={row[0]} wrap={false} style={{ flexDirection: "row", gap: 16 }}>
          {row.map((name) => (
            <Figure key={name} k={k} report={report} name={name} width={quarter} size={SIZE.section} />
          ))}
        </View>
      ))}
    </View>
  );
}

const LANE_COLOR: Record<Lane, string> = { scale: COLOR.success, watch: COLOR.strong, stop: COLOR.destructive, unknown: COLOR.hairline };

/** The team's verdict: a square mark and its word. */
function Verdict({ k, lane }: { k: Kit; lane: Lane | null }) {
  if (!lane) return <Text style={text(SIZE.table, COLOR.secondary)}>—</Text>;
  return (
    <View style={{ flexDirection: "row", gap: 4 }}>
      <Svg width={6} height={6} style={{ marginTop: 4 }}>
        <Rect x={0} y={0} width={6} height={6} fill={LANE_COLOR[lane]} />
      </Svg>
      <Text style={{ ...text(SIZE.table), flex: 1 }}>{k.t(`adAccount.analysis.lanes.${lane}`)}</Text>
    </View>
  );
}

function Campaigns({ k, report }: { k: Kit; report: ShownReport }) {
  const team = report.template === "team";
  const currency = { currency: k.currency };
  const figure = (key: "leads" | "qualified" | "won", width: number): Column<Campaign> => ({ key, label: k.t(`report.columns.${key}`), width, align: "right", cell: (c, w) => cell(k.count(c[key]), w) });
  const columns: Column<Campaign>[] = [
    { key: "name", label: k.t("report.columns.campaign"), cell: (c, w) => words(k.name(c.name), w) },
    { key: "spend", label: k.t("report.columns.spend", currency), width: team ? 54 : 66, align: "right", cell: (c, w) => cell(k.amount(c.spend), w) },
    figure("leads", team ? 32 : 44),
    { key: "cpl", label: k.t("report.columns.cpl", currency), width: team ? 44 : 56, align: "right", cell: (c, w) => (c.otherGoal ? cell(k.t("report.otherGoal"), w, COLOR.secondary) : cell(k.amount(c.cpl), w)) },
    ...(team ? [{ key: "maxCpl", label: k.t("report.columns.maxCpl", currency), width: 44, align: "right" as const, cell: (c: Campaign, w: number) => cell(k.amount(c.maxCpl ?? null), w) }] : []),
    team ? figure("qualified", 40) : { ...figure("qualified", 64), label: k.t("report.steps.qualified") },
    figure("won", 38),
    ...(team ? [{ key: "verdict", label: k.t("report.columns.verdict"), width: 62, inset: 6, cell: (c: Campaign) => <Verdict k={k} lane={c.verdict ?? null} /> }] : []),
  ];
  return (
    <>
      <Heading title={k.t("report.sections.campaigns")} notes={[report.leadsMissing === "now" && k.t("report.leadsMayMissShort"), report.campaigns.some((c) => c.otherGoal) && k.t("report.campaignsNote")]} ahead={report.campaigns.length ? headAndRow(heightOf(k.name(report.campaigns[0].name), restOf(columns))) : 20} />
      {report.campaigns.length ? <Table k={k} columns={columns} rows={report.campaigns as Campaign[]} most={MAX_ROWS.campaigns} /> : <Text style={text(SIZE.prose, COLOR.secondary)}>{k.t("report.noCampaigns")}</Text>}
      <Gap />
    </>
  );
}

const TILE = 58;
/** The figures beside an ad, and what they leave for its name. */
const AD_FIGURES = { spend: 74, leads: 44, cpl: 66 };
const NAME = CONTENT - TILE - AD_FIGURES.spend - AD_FIGURES.leads - AD_FIGURES.cpl - 4 * 12;

function Ads({ k, title, ads, unread }: { k: Kit; title: string; ads: Ad[]; unread: boolean }) {
  if (!ads.length) return null;
  const figure = (label: string, value: string, width: number) => (
    <View style={{ width }}>
      <Text style={{ ...text(SIZE.label, COLOR.secondary), textAlign: "right" }}>{label}</Text>
      {cell(value, width)}
    </View>
  );
  const high = (ad: Ad) => heightOf(k.name(ad.name), NAME, SIZE.table, 500) + (ad.campaign ? heightOf(k.name(ad.campaign), NAME, SIZE.label) : 0) + 20;
  return (
    <>
      <Heading title={title} notes={[unread && k.t("report.leadsMayMissShort")]} ahead={Math.max(TILE, high(ads[0])) + 22} />
      {ads.slice(0, MAX_ROWS.ads).map((ad, i, shown) => {
        const picture = k.picture(ad.picture);
        return (
          <View key={i} wrap={false} style={{ flexDirection: "row", gap: 12, paddingBottom: 10, marginBottom: i === shown.length - 1 ? 0 : 10, borderBottomWidth: 0.5, borderBottomColor: COLOR.hairline }}>
            {picture ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- a PDF image of this library takes no alt; the ad's name stands beside it
              <Image src={picture} style={{ width: TILE, height: TILE, objectFit: "cover" }} />
            ) : (
              <View style={{ width: TILE, height: TILE, backgroundColor: COLOR.well, justifyContent: "center", padding: 4 }}>
                <Text style={{ ...text(SIZE.label, COLOR.muted, 400, 1.2), textAlign: "center" }}>{k.t("report.noPicture")}</Text>
              </View>
            )}
            <View style={{ width: NAME, gap: 2 }}>
              {words(k.name(ad.name), NAME, 500)}
              {ad.campaign && (
                <Lines width={NAME} style={text(SIZE.label, COLOR.secondary)}>
                  {k.name(ad.campaign)}
                </Lines>
              )}
              {ad.verdict && <Verdict k={k} lane={ad.verdict} />}
            </View>
            {figure(k.t("report.figures.spend"), k.money(ad.spend), AD_FIGURES.spend)}
            {figure(k.t("report.figures.leads"), k.count(ad.leads), AD_FIGURES.leads)}
            {figure("CPL", k.money(ad.cpl), AD_FIGURES.cpl)}
          </View>
        );
      })}
      <Gap />
    </>
  );
}

function Segments({ k, report }: { k: Kit; report: ShownReport }) {
  const dimensions = (["placement", "age", "gender"] as const).filter((dimension) => report.segments[dimension]?.length !== 0);
  const known = (path: string) => (k.t.has(path as Parameters<typeof k.t.has>[0]) ? k.t(path as never) : null);
  return dimensions.map((dimension, i) => {
    const rows = report.segments[dimension] ?? [];
    const spend = rows.reduce((sum, row) => sum + (row.spend ?? 0), 0);
    const share = (row: Segment) => (row.spend === null || !spend ? null : row.spend / spend);
    const currency = { currency: k.currency };
    const columns: Column<Segment>[] = [
      { key: "name", label: k.t(`ads.breakdown.dimensions.${dimension}`), cell: (row, w) => words(segmentLabel(dimension, row.key, known, k.name), w) },
      {
        key: "share",
        label: k.t("report.columns.share"),
        width: 130,
        cell: (row) => (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Gauge k={k} share={share(row) ?? 0} width={90} />
            <Text style={text(SIZE.table)}>{k.percent(share(row), 0)}</Text>
          </View>
        ),
      },
      { key: "spend", label: k.t("report.columns.spend", currency), width: 66, align: "right", cell: (row, w) => cell(k.amount(row.spend), w) },
      { key: "results", label: k.t("report.columns.results"), width: 44, align: "right", cell: (row, w) => cell(k.count(row.results), w) },
      { key: "cost", label: k.t("report.columns.costPerResult", currency), width: 76, align: "right", cell: (row, w) => (row.enough ? cell(k.amount(row.costPerResult), w) : cell(k.t("report.notEnough"), w, COLOR.secondary)) },
    ];
    return (
      <Fragment key={dimension}>
        <View wrap={false}>
          {i === 0 && <Heading title={k.t("report.sections.segments")} notes={[k.t("report.segmentsNote"), report.otherSpend > 0 && k.t("report.segmentsMixed")]} ahead={0} />}
          {report.resultsMixed.includes(dimension) && (
            <View style={{ marginBottom: 6 }}>
              <Lines width={PROSE} style={text(SIZE.table, COLOR.secondary)}>
                {k.t("compare.kpi.resultKinds")}
              </Lines>
            </View>
          )}
          {report.segments[dimension] ? <Table k={k} columns={columns} rows={rows} most={MAX_ROWS.segments} /> : <Text style={text(SIZE.table, COLOR.secondary)}>{k.t("report.segmentsUnread", { dimension: k.t(`ads.breakdown.dimensions.${dimension}`) })}</Text>}
        </View>
        <Gap />
      </Fragment>
    );
  });
}

function Funnel({ k, report }: { k: Kit; report: TeamReport }) {
  if (!report.funnel.length) return null;
  const change: Column<TeamReport["funnel"][number]> = {
    key: "change",
    label: k.t("report.columns.change"),
    width: 120,
    cell: (s) => (
      <View>
        {/* The first step has none before it, so there is no share to compare. */}
        {s.rate !== null && <Delta k={k} change={s.change} better="up" />}
        {s.worst && <Text style={text(SIZE.label, COLOR.destructive, 500)}>{k.t("analysis.funnel.worst")}</Text>}
      </View>
    ),
  };
  const columns: Column<TeamReport["funnel"][number]>[] = [
    { key: "step", label: k.t("report.columns.step"), cell: (s) => <Text style={text(SIZE.table, COLOR.ink, s.worst ? 500 : 400)}>{k.t(`report.steps.${s.step}`)}</Text> },
    { key: "count", label: k.t("report.columns.count"), width: 70, align: "right", cell: (s, w) => cell(k.count(s.count), w) },
    {
      key: "rate",
      label: k.t("report.columns.rate"),
      width: 180,
      cell: (s) =>
        s.rate !== null && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Gauge k={k} share={Math.min(1, s.rate)} width={80} />
            <Text style={text(SIZE.table)}>{s.of && k.t(`analysis.funnel.of.${s.of}`, { rate: k.percent(s.rate, s.rate < 0.1 ? 2 : 0) })}</Text>
          </View>
        ),
    },
    ...(report.tooEarly ? [] : [change]),
  ];
  return (
    <>
      <View wrap={false}>
        <Heading title={k.t("report.sections.funnel")} notes={[k.t("analysis.funnel.intro"), report.leadsMissing !== null && k.t("analysis.funnel.known")]} ahead={0} />
        <Table k={k} columns={columns} rows={report.funnel} />
      </View>
      <Gap />
    </>
  );
}

function Attention({ k, report }: { k: Kit; report: TeamReport }) {
  const columns: Column<TeamReport["attention"][number]>[] = [
    { key: "name", label: k.t("report.columns.object"), width: 190, cell: (item, w) => words(k.name(item.name), w, 500) },
    { key: "why", label: k.t("report.columns.why"), cell: (item, w) => words(k.prose(item.why), w) },
  ];
  return (
    <>
      <Heading title={k.t("report.sections.attention")} ahead={report.attention.length ? headAndRow(Math.max(heightOf(k.name(report.attention[0].name), 190, SIZE.table, 500), heightOf(k.prose(report.attention[0].why), restOf(columns)))) : 20} />
      {report.attention.length ? <Table k={k} columns={columns} rows={report.attention} most={MAX_ROWS.attention} /> : <Text style={text(SIZE.prose, COLOR.secondary)}>{report.changedAds ? k.t("report.nothingOfJudged", { count: report.changedAds }) : k.t("report.nothingToFix")}</Text>}
      <Gap />
    </>
  );
}

const WORDS = [["lead", "cpl"], ["qualified", "won"], ["roas", "reach"], ["frequency", "ctr"], ["dash"]] as const;

function Words({ k }: { k: Kit }) {
  return (
    <View wrap={false}>
      <Heading title={k.t("report.sections.words")} ahead={0} />
      <View style={{ gap: 9 }}>
        {WORDS.map((row) => (
          <View key={row[0]} style={{ flexDirection: "row", gap: 24 }}>
            {row.map((word) => (
              <View key={word} style={{ width: (CONTENT - 24) / 2 }}>
                <Text style={text(SIZE.table, COLOR.ink, 500)}>{k.t(`report.words.${word}.term`)}</Text>
                <Lines width={(CONTENT - 24) / 2 - 8} style={text(SIZE.table, COLOR.secondary)}>
                  {k.prose(k.t(`report.words.${word}.text`))}
                </Lines>
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

const COVER_BARS = 190;

function Cover({ k, report }: { k: Kit; report: ShownReport }) {
  const logo = k.picture(report.brand.logo);
  const name = k.name(report.account.name);
  const size = fitted(name, CONTENT * 2, [34, SIZE.figure, SIZE.section], 500);
  const { points } = report.series;
  return (
    <Page size="A4" style={{ backgroundColor: "#ffffff" }}>
      {/* The team's own colour as it is: it carries no words and no figures, so it may be as light as they like. */}
      <View style={{ height: 8, backgroundColor: report.brand.color ?? k.color }} />
      <View style={{ height: 120, paddingTop: 44, paddingHorizontal: SHEET.side }}>
        {logo && (
          // eslint-disable-next-line jsx-a11y/alt-text -- as above; the team's logo says nothing the page needs
          <Image src={logo} style={{ height: 56, maxWidth: 220, objectFit: "contain", objectPosition: "left", alignSelf: "flex-start" }} />
        )}
      </View>
      <View style={{ marginTop: 130, paddingHorizontal: SHEET.side }}>
        <Text style={{ ...text(SIZE.section, COLOR.secondary), marginBottom: 8 }}>{k.t("report.title")}</Text>
        <Lines width={CONTENT} style={text(size, COLOR.ink, 500, 1.2)}>
          {name}
        </Lines>
        <Text style={{ ...text(SIZE.section), marginTop: 18 }}>{k.range(report.period)}</Text>
        {report.compared && <Text style={{ ...text(SIZE.prose, COLOR.secondary), marginTop: 4 }}>{k.t("report.comparedWith", { range: k.range(report.previous) })}</Text>}
        {report.template === "team" && <Text style={{ ...text(SIZE.prose, COLOR.destructive, 500), marginTop: 18 }}>{k.t("report.teamOnly")}</Text>}
      </View>
      {points.length > 0 && (
        <View style={{ position: "absolute", left: 0, bottom: SHEET.bottom, width: SHEET.width }}>
          <CoverBars k={k} points={points} width={SHEET.width} height={COVER_BARS} />
          <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: SHEET.side, marginTop: 6 }}>
            <Text style={text(SIZE.label, COLOR.muted)}>{k.day(points[0].date)}</Text>
            {points.some((p) => p.spend) && <Text style={text(SIZE.label, COLOR.muted)}>{k.t("report.coverArt", { unit: k.unit })}</Text>}
            <Text style={text(SIZE.label, COLOR.muted)}>{k.day(points[points.length - 1].date)}</Text>
          </View>
        </View>
      )}
    </Page>
  );
}

function Report({ report, onPages }: { report: ShownReport; onPages: (count: number) => void }) {
  const k = kitOf(report);
  const team = report.template === "team" ? report : null;
  const { series, headline } = report;
  // How the figures above were counted, where it is not what one would expect.
  const notes = [
    report.otherSpend > 0 && k.t("campaigns.otherSpend", { amount: k.money(report.otherSpend) }),
    report.untilNow && k.t(report.tooEarly ? "report.sameHourLeads" : "report.sameHour"),
    report.compared && !report.leadsMissing && headline.leads.previous !== 0 && k.t("report.sameAge"),
  ].filter((note) => note !== false);
  // The weeks end on the period's last day.
  const shortFirst = series.unit === "week" && series.points.length > 1 && Date.parse(series.points[1].date) - Date.parse(series.points[0].date) < 7 * 86_400_000;
  const account = k.name(report.account.name);
  const small = text(SIZE.label, COLOR.muted, 400, 1.2);
  return (
    <Document title={[account, k.period, team && k.t("report.teamTitle")].filter(Boolean).join(", ")} subject={k.t("report.title")} creator="ADTsunami" producer="ADTsunami" language={report.locale} pdfVersion="1.7">
      <Cover k={k} report={report} />
      <Page size="A4" style={{ backgroundColor: "#ffffff", paddingTop: SHEET.top, paddingBottom: SHEET.bottom, paddingHorizontal: SHEET.side }}>
        <View fixed style={{ position: "absolute", top: 32, left: SHEET.side, width: CONTENT, flexDirection: "row", justifyContent: "space-between", gap: 24 }}>
          <Text style={small}>{cut(account, CONTENT - 130, SIZE.label)}</Text>
          <Text style={small}>{k.period}</Text>
        </View>
        <View fixed style={{ position: "absolute", top: SHEET.height - 40, left: SHEET.side, width: CONTENT, flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ ...small, ...(team && { color: COLOR.destructive }) }}>{k.t(team ? "report.teamOnly" : "report.title")}</Text>
          <Text
            style={{ ...small, width: 120, textAlign: "right" }}
            render={({ pageNumber, totalPages }) => {
              if (totalPages) onPages(totalPages);
              return totalPages ? k.t("report.page", { page: pageNumber, pages: totalPages }) : "";
            }}
          />
        </View>

        <Heading title={k.t("report.sections.summary")} ahead={0} />
        {report.summary !== "" && (
          <Lines width={PROSE} style={{ ...text(SIZE.prose + 1.5, COLOR.ink, 400, 1.5), marginBottom: 20 }}>
            {k.prose(report.summary)}
          </Lines>
        )}
        <Headline k={k} report={report} />
        {notes.length > 0 && (
          <View style={{ marginTop: 14, gap: 4 }}>
            {notes.map((note) => (
              <Lines key={note} width={PROSE} style={text(SIZE.label, COLOR.secondary)}>
                {k.prose(note)}
              </Lines>
            ))}
          </View>
        )}
        <Gap />

        <Heading title={k.t("report.sections.trend", { unit: k.unit })} notes={[shortFirst && k.t("report.trend.shortFirst")]} ahead={130} />
        <DayBars k={k} points={series.points} of="spend" title={k.t("report.trend.spend", { unit: k.unit, currency: k.currency })} write={k.money} />
        <Gap height={16} />
        <DayBars k={k} points={series.points} of="leads" title={k.t("report.trend.leads", { unit: k.unit })} write={k.count} />
        <Gap />

        {report.comment.length > 0 && <Heading title={k.t("report.sections.comment")} ahead={AHEAD_OF_PROSE} />}
        {report.comment.map((paragraph, i) => (
          <Lines key={i} width={PROSE} style={{ ...text(SIZE.prose, COLOR.ink, 400, 1.5), marginBottom: i === report.comment.length - 1 ? 0 : 8 }}>
            {k.prose(paragraph)}
          </Lines>
        ))}
        {report.comment.length > 0 && <Gap />}

        {team && <Attention k={k} report={team} />}
        <Campaigns k={k} report={report} />
        <Ads k={k} title={k.t("report.sections.bestAds")} ads={report.bestAds} unread={report.leadsMissing === "now"} />
        {team && <Ads k={k} title={k.t("report.sections.weakestAds")} ads={team.weakestAds} unread={report.leadsMissing === "now"} />}
        {team && <Funnel k={k} report={team} />}
        <Segments k={k} report={report} />
        <Words k={k} />
      </Page>
    </Document>
  );
}

/** The PDF, or `report_too_long`. */
export async function reportPdf(report: ShownReport): Promise<Uint8Array | "report_too_long"> {
  await loadFonts();
  let pages = 0;
  const pdf = await renderToBuffer(<Report report={report} onPages={(count) => (pages = count)} />);
  return pages > MAX_PAGES ? "report_too_long" : pdf;
}
