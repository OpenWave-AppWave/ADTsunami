"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { followPage, forgetAd, saveAd, saveLibraryNews, saveNote, searchLibrary, takeApart, unfollowPage } from "@/lib/ad-library";
import { LIBRARY_ID, libraryQuery, type LibraryQuery, MAX_NOTE } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { isLocale } from "@/lib/locale";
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

export async function saveAdAction(adId: string, note: string): ReturnType<typeof saveAd> {
  const { user } = await requireMember();
  const parsed = z.object({ adId: libraryId, note: noteText }).safeParse({ adId, note });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveAd(user.id, parsed.data.adId, parsed.data.note));
  if (result.ok) refresh();
  return result;
}

export async function saveNoteAction(adId: string, note: string): ReturnType<typeof saveNote> {
  const { user } = await requireMember();
  const parsed = z.object({ adId: libraryId, note: noteText }).safeParse({ adId, note });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveNote(user.id, parsed.data.adId, parsed.data.note));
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

/** The daily news: the member's own mail, or the team's Slack. */
export async function saveLibraryNewsAction(change: { mail?: boolean; slack?: boolean }): ReturnType<typeof saveLibraryNews> {
  const { user } = await requireMember();
  const parsed = z.strictObject({ mail: z.boolean().optional(), slack: z.boolean().optional() }).safeParse(change);
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveLibraryNews(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}
