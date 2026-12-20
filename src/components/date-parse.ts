// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { addDays, format, isValid, parse } from "date-fns";
import { enUS, pl } from "date-fns/locale";

/*
 * Typed dates and times, read liberally (Postel): whatever a Polish or English speaker would type, the field accepts;
 * what it writes back is one canonical form. Values travel as the native inputs posted them: `yyyy-MM-dd`, `HH:mm`,
 * `yyyy-MM-ddTHH:mm`.
 */
export type DateMode = "date" | "datetime" | "time";

const WORDS: Record<string, number> = {
  dziś: 0,
  dzis: 0,
  dzisiaj: 0,
  today: 0,
  jutro: 1,
  tomorrow: 1,
  pojutrze: 2,
  wczoraj: -1,
  yesterday: -1,
};

const DATE_FORMATS = {
  pl: ["d.M.yyyy", "d.M.yy", "d-M-yyyy", "d/M/yyyy", "d MMMM yyyy", "d MMM yyyy", "d MMMM", "d MMM", "d.M"],
  en: ["M/d/yyyy", "M/d/yy", "d MMMM yyyy", "d MMM yyyy", "MMMM d yyyy", "MMM d yyyy", "MMMM d", "MMM d", "d.M.yyyy"],
};

/** A day from free text, or null. `now` is passed in so the same text always gives the same answer in a render. */
export function parseDay(text: string, lang: "pl" | "en", now: Date): Date | null {
  const t = text.trim().toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").replace(/\.$/, "");
  if (!t) return null;
  if (t in WORDS) return addDays(startOfDay(now), WORDS[t]);
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(t)) return valid(parse(t, "yyyy-M-d", now));
  const locale = lang === "pl" ? pl : enUS;
  for (const f of DATE_FORMATS[lang]) {
    const d = parse(t, f, now, { locale });
    if (isValid(d) && d.getFullYear() > 1900) return d;
  }
  // Polish month names are inflected ("grudnia", "grudzień"); date-fns knows the genitive in MMMM, try the other side too.
  if (lang === "pl") for (const f of DATE_FORMATS.en.slice(2)) {
    const d = parse(t, f, now, { locale: enUS });
    if (isValid(d)) return d;
  }
  return null;
}

/** "9", "9:30", "9.30", "0930", "9:30 pm", "21" → minutes after midnight, or null. */
export function parseTime(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  const m = t.match(/^(\d{1,2})(?:[:.h]?(\d{2}))?(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.[0];
  if (ampm === "p" && h < 12) h += 12;
  if (ampm === "a" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** Free text → canonical value for the mode, or null when it cannot be read. Empty text → "". */
export function parseValue(text: string, mode: DateMode, lang: "pl" | "en", now: Date): string | null {
  const t = text.trim();
  if (!t) return "";
  if (mode === "time") return parseTime(t);
  if (mode === "date") {
    const d = parseDay(t, lang, now);
    return d ? format(d, "yyyy-MM-dd") : null;
  }
  // datetime: the time is the last token(s) that read as a time; the rest is the day.
  const parts = t.split(/\s+|T/);
  for (let cut = parts.length - 1; cut >= 1; cut--) {
    const time = parseTime(parts.slice(cut).join(" "));
    const day = parseDay(parts.slice(0, cut).join(" "), lang, now);
    if (time && day) return `${format(day, "yyyy-MM-dd")}T${time}`;
  }
  const day = parseDay(t, lang, now);
  return day ? `${format(day, "yyyy-MM-dd")}T09:00` : null;
}

/** Canonical value → what the field shows: "20 gru 2026", "09:00", "20 gru 2026, 09:00". */
export function displayValue(value: string, mode: DateMode, lang: "pl" | "en"): string {
  if (!value) return "";
  const locale = lang === "pl" ? pl : enUS;
  if (mode === "time") return value;
  const d = parse(value.slice(0, 10), "yyyy-MM-dd", new Date());
  if (!isValid(d)) return value;
  const day = format(d, "d MMM yyyy", { locale }).replace(/\.$/, "");
  return mode === "datetime" ? `${day}, ${value.slice(11, 16)}` : day;
}

export function toDate(value: string): Date | undefined {
  if (!value || value.length < 10) return undefined;
  const d = parse(value.slice(0, 10), "yyyy-MM-dd", new Date());
  return isValid(d) ? d : undefined;
}

function valid(d: Date) {
  return isValid(d) ? d : null;
}
function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
