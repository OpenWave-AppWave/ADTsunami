import { Rect, Svg, Text, View } from "@react-pdf/renderer";
import type { ShownReport } from "./data";
import type { Kit } from "./kit";
import { COLOR, CONTENT, SIZE, text } from "./style";
import { widthOf } from "./type";

type Point = ShownReport["series"]["points"][number];

const HEIGHT = 74;
const GUTTER = 44;
const TICK = 4;
/** The room a day's label needs under the axis. */
const LABEL = 48;

/** The top of an axis: the next 1, 2, 4 or 5 of the largest value's size, so that half of it is round as well. */
function axisTop(highest: number) {
  if (highest <= 2) return 2;
  const size = 10 ** Math.floor(Math.log10(highest));
  return size * ([1, 2, 4, 5, 10].find((step) => step * size >= highest) as number);
}

/** A quantity per day (or week) as bars over the day axis: one tick under every day (DESIGN.md, chart grammar). */
export function DayBars({ k, points, of, title, write }: { k: Kit; points: Point[]; of: "spend" | "leads"; title: string; write: (value: number) => string }) {
  const known = points.filter((p) => p[of] !== null) as (Point & Record<typeof of, number>)[];
  const heading = <Text style={{ ...text(SIZE.table, COLOR.ink, 500), marginBottom: 6 }}>{title}</Text>;
  if (!known.length)
    return (
      <View wrap={false}>
        {heading}
        <Text style={text(SIZE.table, COLOR.secondary)}>{k.t("report.trend.empty")}</Text>
      </View>
    );
  const highest = known.reduce((best, p) => (p[of] > best[of] ? p : best));
  const top = axisTop(highest[of]);
  const slot = (CONTENT - GUTTER) / points.length;
  const bar = Math.min(28, Math.max(0.6, slot * 0.68));
  const y = (value: number) => HEIGHT - (Math.max(0, value) / top) * HEIGHT;
  const every = Math.max(1, Math.ceil(LABEL / slot));
  return (
    <View wrap={false}>
      {heading}
      <View style={{ height: HEIGHT + 16 }}>
        <Svg width={CONTENT} height={HEIGHT + 8} style={{ position: "absolute", top: 0, left: 0 }}>
          {[top, top / 2].map((value) => (
            <Rect key={value} x={GUTTER} y={y(value)} width={CONTENT - GUTTER} height={0.5} fill={COLOR.hairline} />
          ))}
          {points.map((p, i) => {
            const x = GUTTER + slot * (i + 0.5);
            const value = p[of];
            return value === null ? <Rect key={p.date} x={x - Math.min(2, bar / 2)} y={HEIGHT - 5} width={Math.min(4, bar)} height={0.75} fill={COLOR.muted} /> : <Rect key={p.date} x={x - bar / 2} y={y(value)} width={bar} height={HEIGHT - y(value)} fill={k.color} />;
          })}
          <Rect x={GUTTER} y={HEIGHT} width={CONTENT - GUTTER} height={0.75} fill={COLOR.ink} />
          {points.map((p, i) => (
            <Rect key={p.date} x={GUTTER + slot * (i + 0.5) - 0.25} y={HEIGHT} width={0.5} height={TICK} fill={COLOR.ink} />
          ))}
        </Svg>
        {[top, top / 2, 0].map((value) => (
          <Text key={value} style={{ ...text(SIZE.label, COLOR.muted, 400, 1), position: "absolute", top: y(value) - 4, left: 0, width: GUTTER - 8, textAlign: "right" }}>
            {k.axis(value)}
          </Text>
        ))}
        {points.map((p, i) => {
          // The last regular label gives way when it would touch the edge of the sheet's column.
          if (i % every) return null;
          const label = k.day(p.date);
          const width = widthOf(label, SIZE.label) + 2;
          const left = Math.min(GUTTER + slot * (i + 0.5) - width / 2, CONTENT - width);
          return (
            <Text key={p.date} style={{ ...text(SIZE.label, COLOR.muted, 400, 1), position: "absolute", top: HEIGHT + 8, left, width, textAlign: "center" }}>
              {label}
            </Text>
          );
        })}
      </View>
      <Text style={{ ...text(SIZE.label, COLOR.secondary), marginTop: 4, marginLeft: GUTTER }}>
        {highest[of] > 0 && k.t("report.trend.highest", { value: write(highest[of]), date: k.day(highest.date) })}
        {known.length < points.length && ` ${k.t("report.trend.gaps")}`}
      </Text>
    </View>
  );
}

/** The spend of every day across the whole sheet: the cover's picture is the report's own data. */
export function CoverBars({ k, points, width, height }: { k: Kit; points: Point[]; width: number; height: number }) {
  const top = Math.max(0, ...points.map((p) => p.spend ?? 0));
  const slot = width / Math.max(1, points.length);
  const bar = Math.max(0.6, slot * 0.72);
  return (
    <Svg width={width} height={height + 6}>
      {top > 0 && points.map((p, i) => <Rect key={p.date} x={slot * (i + 0.5) - bar / 2} y={height - ((p.spend ?? 0) / top) * height} width={bar} height={((p.spend ?? 0) / top) * height} fill={k.color} />)}
      <Rect x={0} y={height} width={width} height={1} fill={COLOR.ink} />
      {points.map((p, i) => (
        <Rect key={p.date} x={slot * (i + 0.5) - 0.25} y={height} width={0.5} height={5} fill={COLOR.ink} />
      ))}
    </Svg>
  );
}

/** A share of its whole, drawn to scale on a hairline track. */
export function Gauge({ k, share, width }: { k: Kit; share: number; width: number }) {
  return (
    <Svg width={width} height={4}>
      <Rect x={0} y={1} width={width} height={2} fill={COLOR.hairline} />
      <Rect x={0} y={0} width={Math.min(1, Math.max(0, share)) * width} height={4} fill={k.color} />
    </Svg>
  );
}
