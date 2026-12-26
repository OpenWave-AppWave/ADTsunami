import type { DateTimeFormatOptions } from "next-intl";
import type { AdChangeField, AdChangeObject } from "@/db/schema";
import { type ChangeFormat, type ChangeT, changeValue } from "@/lib/ad-change-text";
import { type Bid, type EditChange, type Place, PLACEMENTS, recordedChanges } from "@/lib/ad-edit-text";
import { humaniseCta } from "@/lib/ad-preview";
import { LEAD_CTAS, LINK_CTAS } from "@/lib/ad-publish-plan";

// Feature 022: how an edit reads, in the review dialog, the history and the team's email and Slack.

/** next-intl's translator of the `changes` namespace, its formatter and the locale (country names). */
export type Words = { t: ChangeT; format: ChangeFormat & { dateTime: (value: Date, options?: DateTimeFormatOptions) => string }; locale: string };
export type ChangeLine = { label: string; before: string; after: string };

/** A location by name: countries in the member's language, a city with its radius. */
export function placeName({ t, locale }: Pick<Words, "t" | "locale">, place: Place) {
  if (place.kind === "country") return countryName(locale, place.key) ?? place.name;
  if (place.kind === "zip") return t("edit.zip", { name: place.name });
  return place.radius === null ? place.name : t("edit.radius", { name: place.name, radius: place.radius });
}

export function countryName(locale: string, code: string | null) {
  return code && /^[A-Z]{2}$/.test(code) ? new Intl.DisplayNames(locale, { type: "region" }).of(code) : undefined;
}

/** A date and time of the ad account's own clock ("YYYY-MM-DDTHH:mm"), never moved to another zone. */
export const accountTime = (format: Words["format"], value: string) => format.dateTime(new Date(`${value}:00Z`), { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** The buttons that have a name of their own; any other of Meta's codes is shown as words. */
export const NAMED_BUTTONS: readonly string[] = [...new Set<string>([...LINK_CTAS, ...LEAD_CTAS, "NO_BUTTON"])];
export const buttonText = (t: ChangeT, code: string | null) => (code === null ? t("edit.buttons.NO_BUTTON") : NAMED_BUTTONS.includes(code) ? t(`edit.buttons.${code}`) : humaniseCta(code));

export const ageRange = (t: ChangeT, min: number, max: number) => t("edit.ages", { min, max: max >= 65 ? "65+" : max });

export function bidText({ t, format }: Pick<Words, "t" | "format">, bid: Bid | null, currency: string) {
  if (!bid) return t("edit.noBid");
  const strategy = t(`edit.bids.${bid.strategy}`);
  if (bid.roas) return t("edit.bidLimit", { strategy, limit: format.number(Number(bid.roas), { maximumFractionDigits: 4 }) });
  return bid.amount ? t("edit.bidLimit", { strategy, limit: format.number(Number(bid.amount), { style: "currency", currency }) }) : strategy;
}

/** Placements grouped by platform; one taken whole is said in a word, a code we have no name for is only counted. */
export function placementsText(t: ChangeT, codes: string[] | null) {
  if (codes === null) return t("edit.automatic");
  let named = 0;
  const parts = Object.entries(PLACEMENTS).flatMap(([platform, positions]) => {
    const picked = positions.filter((position) => codes.includes(`${platform}:${position}`));
    named += picked.length;
    if (picked.length === 0) return [];
    const places = picked.length === positions.length && picked.length > 1 ? t("edit.allPositions") : picked.map((position) => t(`edit.positions.${platform}.${position}`)).join(", ");
    return [t("edit.platformPlaces", { platform: t(`edit.platforms.${platform}`), places })];
  });
  if (codes.length > named) parts.push(t("edit.otherPlacements", { count: codes.length - named }));
  return parts.join("; ");
}

/** Each change with its value before and after in words. */
export function changeLines(words: Words, changes: EditChange[], currency: string): ChangeLine[] {
  const { t, format } = words;
  return changes.map((c) => {
    const line = (before: string, after: string) => ({ label: t(`edit.fields.${c.field}`), before, after });
    switch (c.field) {
      case "name":
        return line(c.before ?? "", c.after ?? "");
      case "start":
      case "end": {
        const none = t(c.field === "start" ? "edit.noStart" : "edit.noEnd");
        const when = (value: string | null) => (value ? accountTime(format, value) : none);
        return line(when(c.before), when(c.after));
      }
      case "bid":
        return line(bidText(words, c.before, currency), bidText(words, c.after, currency));
      case "places": {
        const list = (places: Place[]) => places.map((p) => placeName(words, p)).join(", ") || t("edit.noPlaces");
        return line(list(c.before), list(c.after));
      }
      case "age":
        return line(ageRange(t, ...c.before), ageRange(t, ...c.after));
      case "gender":
        return line(t(`edit.genders.${c.before}`), t(`edit.genders.${c.after}`));
      case "advantage":
        return line(t(c.before ? "edit.on" : "edit.off"), t(c.after ? "edit.on" : "edit.off"));
      case "placements":
        return line(placementsText(t, c.before), placementsText(t, c.after));
      case "text":
      case "headline":
      case "description":
      case "link":
        return line(c.before ?? t("edit.empty"), c.after ?? t("edit.empty"));
      case "button":
        return line(buttonText(t, c.before), buttonText(t, c.after));
      case "form":
        return line(c.before?.name ?? t("edit.empty"), c.after?.name ?? t("edit.empty"));
      case "picture":
        return line(t("edit.oldPicture"), t("edit.newPicture"));
      case "cover":
        return line(t("edit.oldCover"), t("edit.newCover"));
      case "video":
        return line(t(c.before ? "edit.oldVideo" : "edit.empty"), t("edit.newVideo"));
    }
  });
}

// An ad's text may have thousands of characters, and an email or a Slack message carries both sides of it.
const TEXT_SHOWN = 200;
const short = (value: string) => (value.length > TEXT_SHOWN ? `${value.slice(0, TEXT_SHOWN - 1).trimEnd()}…` : value);

/** What one history row changed, as short sentences without a full stop: one per setting of an edit, else one; and what autopilot's cut stands in for. */
export function rowChanges(words: Words, row: { objectType: AdChangeObject; field: AdChangeField; before: string; after: string; currency: string | null; insteadOf?: string[] | null }): string[] {
  const { t, format } = words;
  const changed = (label: string, before: string, after: string) => t("list.changed", { label, before, after });
  switch (row.field) {
    case "create":
      // A form or a video runs nothing by itself, so it is not made paused.
      return [t(row.objectType === "form" ? "fields.createForm" : row.objectType === "video" ? "fields.createVideo" : "fields.create")];
    case "delete":
      return [t(row.objectType === "form" ? "fields.archiveForm" : row.after === "archived" ? "values.archived" : "fields.delete")];
    case "copy":
      return [t("list.copied", { name: row.after })];
    case "edit": {
      const lines = changeLines(words, recordedChanges(row.before, row.after), row.currency ?? "USD");
      return lines.length ? lines.map((l) => changed(l.label, short(l.before), short(l.after))) : [t("fields.edit")];
    }
    default: {
      const shown = (value: string) => changeValue(t, format, row.field, value, row.currency);
      return [changed(t(`fields.${row.field}`), shown(row.before), shown(row.after)), ...(row.insteadOf ? [t("list.insteadOf", { names: row.insteadOf.join(", ") })] : [])];
    }
  }
}
