import { Text, View } from "@react-pdf/renderer";
import type { ReactNode } from "react";
import type { Kit } from "./kit";
import { COLOR, CONTENT, SIZE, text } from "./style";
import { fitted } from "./type";

export type Column<Row> = { key: string; label: string; /** Points; the one column without it takes what is left. */ width?: number; align?: "right"; /** More space before it, where figures end and words begin. */ inset?: number; cell: (row: Row, width: number) => ReactNode };

const GAP = 8;
const PADDING = 5.5;
/** The head and a first row with text this high: what a title above a table must keep beside it. */
export const headAndRow = (height: number) => 34 + height + 2 * PADDING;

/** What the columns with a width leave for the one without. */
export const restOf = (columns: { width?: number }[]) => CONTENT - columns.reduce((sum, c) => sum + (c.width ?? 0), 0) - GAP * (columns.length - 1);

/** A figure on one line at the right edge; one too wide for its column is set smaller rather than cut. */
export const cell = (value: string, width: number, color = COLOR.ink) => <Text style={{ ...text(fitted(value, width, [SIZE.table, 8, 7, 6]), color), textAlign: "right" }}>{value}</Text>;

/** Rows under a head that comes back on every page the table runs onto; a row is never cut between two pages. */
export function Table<Row>({ k, columns, rows, most = rows.length }: { k: Kit; columns: Column<Row>[]; rows: Row[]; most?: number }) {
  const rest = restOf(columns);
  const widths = columns.map((c) => c.width ?? rest);
  return (
    <View>
      <View fixed style={{ flexDirection: "row", gap: GAP, alignItems: "flex-end", paddingBottom: 5, borderBottomWidth: 0.75, borderBottomColor: COLOR.ink }}>
        {columns.map((c, i) => (
          <Text key={c.key} style={{ ...text(SIZE.label, COLOR.secondary, 500, 1.2), width: widths[i], paddingLeft: c.inset, textAlign: c.align ?? "left" }}>
            {c.label}
          </Text>
        ))}
      </View>
      {rows.slice(0, most).map((row, r) => (
        <View key={r} wrap={false} style={{ flexDirection: "row", gap: GAP, alignItems: "flex-start", paddingVertical: PADDING, borderBottomWidth: 0.5, borderBottomColor: COLOR.hairline }}>
          {columns.map((c, i) => (
            <View key={c.key} style={{ width: widths[i], paddingLeft: c.inset, alignItems: c.align === "right" ? "flex-end" : "stretch" }}>
              {c.cell(row, widths[i])}
            </View>
          ))}
        </View>
      ))}
      {rows.length > most && <Text style={{ ...text(SIZE.table, COLOR.secondary), marginTop: 6 }}>{k.t("report.more", { count: k.count(rows.length - most) })}</Text>}
    </View>
  );
}
