import type { LibraryAd, LibraryQuery } from "@/lib/ad-library-rows";
import type { Locale } from "@/lib/locale";
import type { Result } from "@/lib/team";

// Feature 031: signatures first; the bodies follow in the next commits.
const later = (): never => {
  throw new Error("not built yet");
};

/**
 * Why nothing was read. `until` (ISO) says when it is worth trying again.
 * `library_no_key`: no Zernio key; `library_key_refused`: Zernio refuses it; `library_no_card`: Zernio wants a card on file;
 * `library_closed`: Meta's archive is closed to Zernio; `library_member_limit`: 20 an hour for one member;
 * `library_limit`: the team's 40 an hour are used up; `library_wait`: Zernio or Meta said to wait;
 * `library_words`: nothing to search for, or a link that leads to no Page; `library_unavailable`: anything else.
 */
export type LibraryError = "library_no_key" | "library_key_refused" | "library_no_card" | "library_closed" | "library_member_limit" | "library_limit" | "library_wait" | "library_words" | "library_unavailable";
export type LibraryFound = { ok: true; ads: LibraryAd[]; /** For the next page of the same search; null on the last. */ cursor: string | null } | { ok: false; error: LibraryError; until: string | null };

/** What a member may still search now, without asking Zernio: `blocked` as `searchLibrary` would answer. */
export type LibraryState = { left: number; blocked: { error: LibraryError; until: string | null } | null };
export const libraryState = async (_memberId: string): Promise<LibraryState> => later();

export const searchLibrary = async (_memberId: string, _query: LibraryQuery, _cursor?: string | null): Promise<LibraryFound> => later();

/** A followed Page; counts are of the ads the daily reading knows. `name` is the Page's id until its first ad is read. */
export type FollowedPage = {
  id: string;
  name: string;
  followedBy: string | null;
  followedAt: string;
  /** Null until the first reading. */
  readAt: string | null;
  /** Why the last reading failed; `readAt` is still the last good one. */
  error: LibraryError | null;
  /** False: it has more running ads than are read (200), so nothing is said to have ended. */
  whole: boolean;
  running: number;
  new1: number;
  new7: number;
  ended7: number;
  long: number;
};
export const competitors = async (): Promise<FollowedPage[]> => later();
/** One followed Page with its running ads and those that ended within a year; null when nobody follows it. */
export const competitor = async (_pageId: string): Promise<{ page: FollowedPage; ads: LibraryAd[] } | null> => later();

/** Follows a Page by its id or a pasted link. Errors: `invalid`, `library_page_link`, `library_too_many`. Following twice is fine. */
export const followPage = async (_memberId: string, _pageOrLink: string): Promise<Result<{ pageId: string }>> => later();
export const unfollowPage = async (_memberId: string, _pageId: string): Promise<Result> => later();

export const saveAd = async (_memberId: string, _adId: string, _note?: string): Promise<Result> => later();
export const saveNote = async (_memberId: string, _adId: string, _note: string): Promise<Result> => later();
/** Takes an ad out of the saved ones. */
export const forgetAd = async (_memberId: string, _adId: string): Promise<Result> => later();
/** The team's saved ads, newest first, with the companies and members there are to filter by. */
export type SavedAds = { ads: LibraryAd[]; pages: { id: string; name: string }[]; members: { id: string; name: string }[] };
export const saved = async (_filter?: { pageId?: string | null; memberId?: string | null }): Promise<SavedAds> => later();

/** "Rozłóż pomysł": one paid call for an ad, then kept for everybody. Errors: `not_found`, `rate_limited`, `library_no_text`, and those of `aiJson`. */
export const takeApart = async (_memberId: string, _adId: string, _locale: Locale): Promise<Result<{ ad: LibraryAd }>> => later();
/** What a new ad starts from: the idea as notes for the texts (up to 500 characters); null without a known idea. */
export const ideaFor = async (_adId: string): Promise<{ id: string; pageName: string; notes: string } | null> => later();

/** The small picture (JPEG, 240 px), fetched from Meta the first time; null when there is none. */
export const pictureOf = async (_adId: string): Promise<Buffer | null> => later();

/** The daily news: a member's own mail (on unless switched off) and the team's Slack (off until switched on). */
export type LibraryNews = { mail: boolean; slack: boolean };
export const libraryNews = async (_memberId: string): Promise<LibraryNews> => later();
export const saveLibraryNews = async (_memberId: string, _change: Partial<LibraryNews>): Promise<Result> => later();
