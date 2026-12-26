/**
 * How a trend is drawn, on the pages and in PDF reports: a bar per day, and past this many days a bar per week. The weeks end
 * on the last day, so that the newest bar is a whole week and a short one at the end is never read as a fall; the first may be shorter.
 */
export const DAYS_DRAWN = 45;

export const weekly = (days: number) => days > DAYS_DRAWN;
/** Days the first week lacks. */
export const lackingDays = (days: number) => (weekly(days) ? (7 - (days % 7)) % 7 : 0);
/** For a chart that counts its weeks from the first point (`DayBars`): empty days before it make them end on the last one. */
export const evened = (points: { label: string; value: number }[]) => [...Array.from({ length: lackingDays(points.length) }, () => ({ label: points[0].label, value: 0 })), ...points];
