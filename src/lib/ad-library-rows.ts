import { z } from "zod";
import { addDays } from "@/lib/report-period";
import { toStorable } from "@/lib/storable";

// Feature 031, pure and client-safe: ads of Meta's Ad Library as Zernio returns them, and what the pages work out of them.

/** What the ad shows; null when Meta did not render it for Zernio. */
export type LibraryKind = "image" | "video" | "carousel" | "text";
/** What another advertiser's ad says. Foreign words, only ever shown as plain text. */
export type LibraryContent = {
  bodies: string[];
  titles: string[];
  captions: string[];
  descriptions: string[];
  /** Where it leads: hosts only, in the order of the ad. */
  hosts: string[];
  platforms: string[];
  languages: string[];
  kind: LibraryKind | null;
};

/** An ad's idea in our own words, written by the AI (`takeApart`), in the language of the member who asked first. */
export const ideaSchema = z.object({
  hook: z.string().trim().min(1).max(500),
  promise: z.string().trim().max(500),
  proof: z.string().trim().max(500),
  call: z.string().trim().max(500),
  form: z.string().trim().max(500),
  takeOver: z.string().trim().min(1).max(800),
});
export type LibraryIdea = z.infer<typeof ideaSchema>;

/** An ad as every list shows it: plain JSON, times as ISO strings, days as YYYY-MM-DD. */
export type LibraryAd = {
  id: string;
  pageId: string;
  pageName: string;
  content: LibraryContent;
  startedOn: string | null;
  /** Null while it runs, and for an ended ad whose end Meta does not say. */
  stoppedOn: string | null;
  active: boolean;
  /** For how many days it runs or ran; null when nobody knows. */
  days: number | null;
  /** Estimated by Meta, people in the EU. */
  euReach: number | null;
  /** Whether `/api/library/<id>/picture` may have one: it can still answer 404. */
  hasPicture: boolean;
  idea: LibraryIdea | null;
  saved: { note: string; by: string | null; at: string } | null;
  /** Its Page is followed. */
  followed: boolean;
  /** When the daily reading met it as a new ad; null for ads that were there at the first reading or came from a search. */
  newAt: string | null;
  /** When the daily reading noticed that it ended. */
  endedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Meta keeps an ad for one year after it ran: only our copy is left. */
  gone: boolean;
};

/** Meta's archive holds commercial ads that reached one of these. */
export const LIBRARY_COUNTRIES = ["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"] as const;
export const LIBRARY_ID = /^\d{1,32}$/;
export const MAX_FOLLOWED = 50;
export const MAX_NOTE = 500;
/** Ads that run for longer than this are the "long running" ones. */
export const LONG_DAYS = 30;

/** A search as the address of the page keeps it; what does not fit falls back to the default. */
export const libraryQuery = z.object({
  /** Words, or a pasted link of a Page in the Ad Library (`pageOfLink`). */
  q: z.string().trim().max(500).default("").catch(""),
  /** A Page instead of words. */
  page: z.string().regex(LIBRARY_ID).nullable().default(null).catch(null),
  country: z.enum([...LIBRARY_COUNTRIES, "ALL"]).default("PL").catch("PL"),
  status: z.enum(["active", "ended"]).default("active").catch("active"),
  media: z.enum(["all", "image", "video"]).default("all").catch("all"),
  /** ISO 639-1; empty: any. */
  language: z.string().regex(/^([a-z]{2})?$/).default("").catch(""),
});
export type LibraryQuery = z.infer<typeof libraryQuery>;
/** Zernio takes at most this many characters. */
export const MAX_WORDS = 100;

export const LIBRARY_ORDERS = ["longest", "reach", "newest"] as const;
export type LibraryOrder = (typeof LIBRARY_ORDERS)[number];

/** The Page a pasted link of Meta's Ad Library is about, or null: words are searched for as they are. */
export function pageOfLink(typed: string): string | null {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`);
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$/.test(url.hostname) || !/^\/ads\/library\/?$/.test(url.pathname)) return null;
  const id = url.searchParams.get("view_all_page_id") ?? "";
  return LIBRARY_ID.test(id) ? id : null;
}

/** Whether something is a link at all, so that one that leads to no Page is not searched for as words. */
export const looksLikeLink = (typed: string) => /^(https?:\/\/|(www\.|m\.)?facebook\.com\/)/i.test(typed.trim());

/** Meta's public pages, without any token. */
export const libraryAdLink = (id: string) => `https://www.facebook.com/ads/library/?id=${id}`;
export const libraryPageLink = (pageId: string) => `https://www.facebook.com/ads/library/?active_status=active&ad_type=all&country=ALL&view_all_page_id=${pageId}`;

const DAY = 86_400_000;
const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY;

/** For how many days an ad runs or ran. */
export function runningDays({ startedOn, stoppedOn, active }: Pick<LibraryAd, "startedOn" | "stoppedOn" | "active">, today: string): number | null {
  const end = active ? today : stoppedOn;
  return startedOn && end ? Math.max(0, dayNumber(end) - dayNumber(startedOn)) : null;
}

/** Meta shows an ad for a year after it last ran. */
export const leftLibrary = ({ active, stoppedOn, lastSeenOn }: { active: boolean; stoppedOn: string | null; lastSeenOn: string }, today: string) =>
  dayNumber(today) - dayNumber(!active && stoppedOn ? stoppedOn : lastSeenOn) > 365;

/** The loaded ads in the chosen order; what nobody knows comes last, equal ones stay as they were. */
export function orderAds<T extends Pick<LibraryAd, "days" | "euReach" | "startedOn">>(ads: readonly T[], order: LibraryOrder): T[] {
  const value = (ad: T) => (order === "longest" ? ad.days : order === "reach" ? ad.euReach : ad.startedOn && dayNumber(ad.startedOn)) ?? -1;
  return [...ads].sort((a, b) => Number(value(b)) - Number(value(a)));
}

/** A followed Page's lists, each from the same ads: new within `days`, ended within `days`, running for over 30 days. */
export const isNewAd = (ad: Pick<LibraryAd, "newAt">, days: number, now = Date.now()) => ad.newAt !== null && now - Date.parse(ad.newAt) < days * DAY;
export const isEndedLately = (ad: Pick<LibraryAd, "endedAt">, days: number, now = Date.now()) => ad.endedAt !== null && now - Date.parse(ad.endedAt) < days * DAY;
export const isLongRunning = (ad: Pick<LibraryAd, "active" | "days">) => ad.active && ad.days !== null && ad.days > LONG_DAYS;

// ---- Zernio's rows

/** One ad as it is kept; `picture` is Meta's signed address, which stays on the server. */
export type LibraryRow = { id: string; pageId: string; pageName: string | null; content: LibraryContent; startedOn: string | null; stopsOn: string | null; euReach: number | null; picture: string | null };

const MAX_TEXTS = 10;
const texts = (value: unknown, max: number) =>
  Array.isArray(value) ? [...new Set(value.flatMap((v) => (typeof v === "string" && v.trim() ? [toStorable(v.trim(), max)] : [])))].slice(0, MAX_TEXTS) : [];
/** Short words of Meta's own: platforms and languages. */
const codes = (value: unknown) => texts(value, 30).map((v) => v.toLowerCase()).filter((v) => /^[a-z_-]+$/.test(v));

/** A day Meta names, as it is or as the start of a time. */
function day(value: unknown): string | null {
  const found = typeof value === "string" ? /^\d{4}-\d{2}-\d{2}(?=$|T)/.exec(value)?.[0] : undefined;
  return found && !Number.isNaN(Date.parse(found)) && addDays(found, 0) === found ? found : null;
}

function hostOf(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.hostname ? [url.hostname.replace(/^www\./, "").slice(0, 200)] : [];
  } catch {
    return [];
  }
}

const id = (value: unknown) => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof text === "string" && LIBRARY_ID.test(text) ? text : null;
};
const address = (value: unknown) => (typeof value === "string" && value.length <= 4000 && /^https?:\/\//.test(value) ? value : null);

/** One row of the archive. Only an ad without its own or its Page's id is left out; any other strange part is just missing. */
export function libraryRow(value: unknown): LibraryRow | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const [adId, pageId] = [id(row.id), id(row.page_id)];
  if (!adId || !pageId) return null;
  const media = Array.isArray(row.media) ? row.media.filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null) : null;
  const first = media?.map((m) => address(m.type === "video" ? m.thumbnail_url : m.url)).find(Boolean) ?? null;
  const kind = !media ? null : !media.length ? "text" : media.length > 1 ? "carousel" : media[0].type === "video" ? "video" : media[0].type === "image" ? "image" : null;
  const reach = Number(row.eu_total_reach ?? Number.NaN);
  return {
    id: adId,
    pageId,
    pageName: (typeof row.page_name === "string" && toStorable(row.page_name.trim())) || null,
    content: {
      bodies: texts(row.ad_creative_bodies, 5000),
      titles: texts(row.ad_creative_link_titles, 500),
      captions: texts(row.ad_creative_link_captions, 500),
      descriptions: texts(row.ad_creative_link_descriptions, 1000),
      hosts: [...new Set(Array.isArray(row.destination_urls) ? row.destination_urls.flatMap(hostOf) : [])].slice(0, MAX_TEXTS),
      platforms: codes(row.publisher_platforms),
      languages: codes(row.languages),
      kind,
    },
    startedOn: day(row.ad_delivery_start_time),
    stopsOn: day(row.ad_delivery_stop_time),
    euReach: Number.isSafeInteger(reach) && reach >= 0 && reach <= 2_000_000_000 ? reach : null,
    picture: first,
  };
}
