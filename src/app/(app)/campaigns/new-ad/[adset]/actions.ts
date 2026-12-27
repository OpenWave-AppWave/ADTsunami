"use server";

import { z } from "zod";
import { discardOneAd, nextOneAd, orderOneAd, previewOneAd, saveOneAd, stopOneAd } from "@/lib/ad-generator/one-ad";
import { AI_FIELDS, type OneAdActions, oneAdFields, ownWords } from "@/lib/ad-generator/one-ad-view";
import { withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

// One ad into an ad set on one screen (feature 035). All of them go through `runLong` (`OneAdActions` says what they take
// and answer), so none renders the page under the member's hands; creating is `createAdAction` of the generator.

const id = z.uuid();
const invalid = { ok: false, error: "invalid" } as const;
const limited = { ok: false, error: "rate_limited" } as const;

const save = z.tuple([z.strictObject({ id: id.nullable(), adsetId: z.string().regex(/^\d{1,32}$/) }), oneAdFields, oneAdFields.optional(), oneAdFields.optional(), ownWords.optional()]);
export async function saveOneAdAction(...sent: Parameters<OneAdActions["saveOneAd"]>): ReturnType<OneAdActions["saveOneAd"]> {
  const { user } = await requireMember();
  const parsed = save.safeParse(sent);
  if (!parsed.success) return invalid;
  const [at, fields, base, last, own] = parsed.data;
  return withoutQueryValues(saveOneAd(at, fields, user.id, user.locale === "en" ? "en" : "pl", base, last, own));
}

const press = z.strictObject({ key: z.uuid({ version: "v4" }), what: z.enum(["all", "texts", "picture"]), over: z.array(z.enum(AI_FIELDS)).max(AI_FIELDS.length) });
export async function orderOneAdAction(draft: string, order: Parameters<OneAdActions["orderOneAd"]>[1]): ReturnType<OneAdActions["orderOneAd"]> {
  const { user, session } = await requireMember();
  const parsed = z.object({ draft: id, order: press }).safeParse({ draft, order });
  if (!parsed.success) return invalid;
  return withoutQueryValues(orderOneAd(parsed.data.draft, user.id, parsed.data.order, (tx) => stillSignedIn(tx, user.id, session.id)));
}

export async function stopOneAdAction(draft: string): ReturnType<OneAdActions["stopOneAd"]> {
  const { user } = await requireMember();
  return id.safeParse(draft).success ? withoutQueryValues(stopOneAd(draft, user.id)) : invalid;
}

/** Reads live, like the summary of the five steps (30 per minute per member together). */
export async function previewOneAdAction(draft: string): ReturnType<OneAdActions["previewOneAd"]> {
  const { user } = await requireMember();
  if (!id.safeParse(draft).success) return invalid;
  if (!allow(`publish-read:${user.id}`, 30, 60_000)) return limited;
  return withoutQueryValues(previewOneAd(draft, user.id));
}

export async function discardOneAdAction(draft: string): ReturnType<OneAdActions["discardOneAd"]> {
  const { user } = await requireMember();
  return id.safeParse(draft).success ? withoutQueryValues(discardOneAd(draft, user.id)) : invalid;
}

export async function nextOneAdAction(draft: string, publish: string): ReturnType<OneAdActions["nextOneAd"]> {
  const { user } = await requireMember();
  return id.safeParse(draft).success && id.safeParse(publish).success ? withoutQueryValues(nextOneAd(draft, publish, user.id)) : invalid;
}
