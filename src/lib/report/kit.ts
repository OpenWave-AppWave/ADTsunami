import { createFormatter, createTranslator, type NumberFormatOptions } from "next-intl";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import { markColor } from "./color";
import type { ShownReport } from "./data";
import { drawable, MAX_ALL_BYTES } from "./picture";
import { printable } from "./type";

const DASH = "—";
/** From here on amounts are rounded ("12,3 mln zł"): the digits would not fit and nobody reads them. */
const HUGE = 10_000_000;

/** Prose without a one-letter word ("a", "i", "w") left at the end of a line, as Polish is set. */
const joined = (value: string) => value.replace(/(?<=^|\s)([aiouwz]) /gi, "$1\u00a0");

/** The words, number formats and pictures of one report, for every part of it. */
export function kitOf(report: ShownReport) {
  const { locale, account, period, brand } = report;
  const t = createTranslator({ locale, messages: locale === "pl" ? pl : en });
  const formatter = createFormatter({ locale, timeZone: "UTC" });
  // Thousands are always parted: Polish would write 5237,40 above 14 870,35.
  const number = (value: number, options: NumberFormatOptions = {}) => formatter.number(value, { useGrouping: "always", ...options }).replace("-", "\u2212");
  const noon = (iso: string) => new Date(`${iso}T12:00:00Z`);
  const digits = new Intl.NumberFormat("en", { style: "currency", currency: account.currency }).resolvedOptions().maximumFractionDigits;
  const shown = (value: number | null, write: (value: number) => string) => (value === null ? DASH : write(value));
  const huge = (value: number) => Math.abs(value) >= HUGE;
  let left = MAX_ALL_BYTES;
  return {
    t,
    color: markColor(brand.color),
    unit: report.series.unit,
    currency: account.currency,
    money: (value: number | null) => shown(value, (v) => number(v, { style: "currency", currency: account.currency, ...(huge(v) && { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 }) })),
    /** An amount in a column whose head names the currency. */
    amount: (value: number | null) => shown(value, (v) => number(v, huge(v) ? { notation: "compact", maximumFractionDigits: 1 } : { minimumFractionDigits: digits, maximumFractionDigits: digits })),
    count: (value: number | null) => shown(value, (v) => number(v, huge(v) ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 })),
    /** A round number on a chart's axis. */
    axis: (value: number) => number(value, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }),
    percent: (value: number | null, maximumFractionDigits = 1) => shown(value, (v) => number(v, { style: "percent", maximumFractionDigits })),
    times: (value: number | null) => shown(value, (v) => t("stats.roasValue", { value: number(v, huge(v) ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 }) })),
    signed: (value: number) => number(value, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: Math.abs(value) < 0.1 ? 1 : 0 }),
    day: (iso: string) => formatter.dateTime(noon(iso), { day: "numeric", month: "short" }),
    range: (span: ShownReport["period"]) => formatter.dateTimeRange(noon(span.since), noon(span.until), { day: "numeric", month: "long", year: "numeric" }),
    period: formatter.dateTimeRange(noon(period.since), noon(period.until), { day: "numeric", month: "short", year: "numeric" }),
    name: (value: string) => printable(value) || t("report.unnamed"),
    prose: (value: string) => joined(printable(value)),
    /** The next picture of the report, while all of them together stay within what an email carries. */
    picture: (bytes: Uint8Array | null) => {
      const picture = drawable(bytes);
      if (!picture || picture.data.length > left) return null;
      left -= picture.data.length;
      return picture;
    },
  };
}
export type Kit = ReturnType<typeof kitOf>;
