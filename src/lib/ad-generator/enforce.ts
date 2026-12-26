import { fittingCta, type Goal } from "@/lib/ad-goals";
import { toStorable } from "@/lib/storable";
import type { CopyPackage } from "./schema";

// Meta's lead ad limits (research: headline 40, description 30, the first 125 characters of primary text show before "more").
export const LIMITS = { headline: 40, description: 30, primaryVisible: 125, onImageWords: 7, questions: 3 } as const;

/** `value` cut to `max` characters at a word boundary (with an ellipsis when cut). */
export function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  const head = toStorable(value, max - 1);
  const space = head.lastIndexOf(" ");
  return `${(space > max * 0.6 ? head.slice(0, space) : head).trimEnd()}…`;
}

/** `copied_words`: at least 7 words in a row are those of the ad it took its idea from; `text` is the passage. */
export type Flag = { ad: number | null; field: string; message: "trimmed" | "hook_not_visible" | "too_many_words" | "too_many_questions" | "copied_words"; text?: string };

/** Applies Meta's limits and the goal's buttons to a package; returns the package and what was changed or should be checked. */
export function enforceLimits(pkg: CopyPackage, goal: Goal): { pkg: CopyPackage; flags: Flag[] } {
  const flags: Flag[] = [];
  const ads = pkg.ads.map((ad, i) => {
    const headline = cut(ad.headline, LIMITS.headline);
    const description = cut(ad.description, LIMITS.description);
    if (headline !== ad.headline) flags.push({ ad: i, field: "headline", message: "trimmed" });
    if (description !== ad.description) flags.push({ ad: i, field: "description", message: "trimmed" });
    const hookStart = ad.hook.slice(0, 30).toLowerCase();
    if (hookStart && !ad.primaryText.slice(0, LIMITS.primaryVisible).toLowerCase().includes(hookStart)) flags.push({ ad: i, field: "primaryText", message: "hook_not_visible" });
    const words = ad.image.onImageText.split(/\s+/).filter(Boolean);
    const onImageText = words.length > LIMITS.onImageWords ? words.slice(0, LIMITS.onImageWords).join(" ") : ad.image.onImageText;
    if (onImageText !== ad.image.onImageText) flags.push({ ad: i, field: "onImageText", message: "too_many_words" });
    return { ...ad, headline, description, cta: fittingCta(goal, ad.cta), image: { ...ad.image, onImageText } };
  });
  const { form } = pkg;
  if (form && form.questions.length > LIMITS.questions) flags.push({ ad: null, field: "form.questions", message: "too_many_questions" });
  return { pkg: { ...pkg, ads, form: form && { ...form, questions: form.questions.slice(0, LIMITS.questions) } }, flags };
}
