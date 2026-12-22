// A formula where a cell starts, also a cell the reader makes itself: Excel and LibreOffice in Polish split on semicolons,
// and then the quotes no longer hold the text together.
const FORMULA = /(^|[;\t\n]|\r(?!\n))(?=[\s"]*[=+\-@])/g;

/** One CSV cell (RFC 4180): text quoted; what a spreadsheet would run as a formula gets a `'` before it (SR-002). */
export function csvCell(value: string | number | boolean | Date | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return String(value);
  const safe = value.replace(FORMULA, "$1'").replace(/^[\t\r]/, "'$&");
  return `"${safe.replace(/"/g, '""')}"`;
}

/** One CSV line with its CRLF ending. */
export const csvRow = (values: (string | number | boolean | Date | null | undefined)[]) => `${values.map(csvCell).join(",")}\r\n`;
