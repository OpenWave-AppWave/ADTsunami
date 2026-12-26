"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { followPage, forgetAd, libraryMarks, restoreAd, retryPages, saveAd, saveLibraryNews, saveNote, searchLibrary, takeApart, unfollowPage } from "@/lib/ad-library";
import { LIBRARY_ID, libraryQuery, type LibraryQuery, MAX_NOTE } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { isLocale } from "@/lib/locale";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const libraryId = z.string().regex(LIBRARY_ID);
const noteText = z.string().trim().max(MAX_NOTE);
const invalid = { ok: false, error: "invalid" } as const;
/** The lists of all three tabs, for whoever opens them next. */
const refresh = () => revalidatePath("/inspirations", "layout");

/** One question to Meta's library; `cursor`: its next page. */
export async function searchLibraryAction(query: LibraryQuery, cursor: string | null): ReturnType<typeof searchLibrary> {
  const { user } = await requireMember();
  const parsed = z.object({ query: libraryQuery, cursor: z.string().max(5000).nullable() }).safeParse({ query, cursor });
  if (!parsed.success) return { ok: false, error: "library_words", until: null };
  return withoutQueryValues(searchLibrary(user.id, parsed.data.query, parsed.data.cursor));
}

/** "Rozłóż pomysł": paid once an ad, then kept for everybody. */
export async function takeApartAction(adId: string): ReturnType<typeof takeApart> {
  const { user } = await requireMember();
  const parsed = libraryId.safeParse(adId);
  if (!parsed.success) return invalid;
  return withoutQueryValues(takeApart(user.id, parsed.data, isLocale(user.locale) ? user.locale : "pl"));
}

export async function followPageAction(pageOrLink: string): ReturnType<typeof followPage> {
  const { user } = await requireMember();
  const parsed = z.string().trim().min(1).max(2000).safeParse(pageOrLink);
  if (!parsed.success) return { ok: false, error: "library_page_link" };
  const result = await withoutQueryValues(followPage(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

export async function unfollowPageAction(pageId: string): ReturnType<typeof unfollowPage> {
  const { user } = await requireMember();
  const parsed = libraryId.safeParse(pageId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(unfollowPage(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

/** Puts an ad aside; one a teammate has put aside already stays as they left it, and comes back so. */
export async function saveAdAction(adId: string): ReturnType<typeof saveAd> {
  const { user } = await requireMember();
  const parsed = libraryId.safeParse(adId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveAd(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

/** `seen`: the note as the member knew it; one that changed since is never written over. */
export async function saveNoteAction(adId: string, note: string, seen: string): ReturnType<typeof saveNote> {
  const { user } = await requireMember();
  const parsed = z.object({ adId: libraryId, note: noteText, seen: z.string().max(MAX_NOTE) }).safeParse({ adId, note, seen });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveNote(user.id, parsed.data.adId, parsed.data.note, parsed.data.seen));
  if (result.ok) refresh();
  return result;
}

export async function forgetAdAction(adId: string): ReturnType<typeof forgetAd> {
  const { user } = await requireMember();
  const parsed = libraryId.safeParse(adId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(forgetAd(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

/** "Cofnij": the ad is saved again as it was, by whom and when included. */
export async function restoreAdAction(adId: string): ReturnType<typeof restoreAd> {
  const { user } = await requireMember();
  const parsed = libraryId.safeParse(adId);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(restoreAd(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

/** What the team did meanwhile with ads a page still holds; asks only our database. */
export async function libraryMarksAction(adIds: string[]): ReturnType<typeof libraryMarks> {
  await requireMember();
  const parsed = z.array(libraryId).max(1000).safeParse(adIds);
  return parsed.success ? withoutQueryValues(libraryMarks(parsed.data)) : {};
}

/** Reads the followed companies once more whose last reading failed. */
export async function retryPagesAction() {
  const { user } = await requireMember();
  if (!allow(`library-retry:${user.id}`, 3, 60_000)) return { ok: false, error: "rate_limited" } as const;
  await withoutQueryValues(retryPages());
  refresh();
  return { ok: true } as const;
}

/** The daily news: the member's own mail, or the team's Slack. */
export async function saveLibraryNewsAction(change: { mail?: boolean; slack?: boolean }): ReturnType<typeof saveLibraryNews> {
  const { user } = await requireMember();
  const parsed = z.strictObject({ mail: z.boolean().optional(), slack: z.boolean().optional() }).safeParse(change);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveLibraryNews(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}
