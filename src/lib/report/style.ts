import { FAMILY } from "./type";

// The suite's light tokens (design-system/css/globals.css) as hex: a PDF knows no oklch. The sheet stays white for print.
export const COLOR = {
  ink: "#13161a",
  secondary: "#494e52",
  muted: "#666b70",
  hairline: "#dad9d5",
  strong: "#8e9398",
  well: "#f4f3f0",
  success: "#00754b",
  warning: "#8f5e00",
  warningBg: "#fdf1dc",
  destructive: "#b5322b",
};

/** A4 in points, its margins and what is left between them. */
export const SHEET = { width: 595.28, height: 841.89, side: 48, top: 72, bottom: 64 };
export const CONTENT = SHEET.width - 2 * SHEET.side;

/** Five sizes, as on screen: labels, tables, prose, section titles, the figures that matter. */
export const SIZE = { label: 8, table: 9, prose: 10.5, section: 15, figure: 25 };
export const text = (fontSize: number, color = COLOR.ink, fontWeight: 400 | 500 = 400, lineHeight = 1.4) => ({ fontFamily: FAMILY, fontSize, color, fontWeight, lineHeight });
