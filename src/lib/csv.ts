/** One CSV cell (RFC 4180): text quoted; cells a spreadsheet would run as a formula get a leading `'` (SR-002). */
export function csvCell(value: string | number | boolean | Date | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== "string") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** One CSV line with its CRLF ending. */
export const csvRow = (values: (string | number | boolean | Date | null | undefined)[]) => `${values.map(csvCell).join(",")}\r\n`;
