"use client";

import { useTranslations } from "next-intl";
import { Field } from "@/components/field";
import { Button } from "@/components/ui/button";
import type { OneAdFields } from "@/lib/ad-generator/one-ad-view";
import { isHttpsUrl } from "@/lib/lead-form";
import { addedTags, MAX_TAGS, MAX_TAGS_LENGTH, takenTags, taggedAddress, urlTags, USUAL_TAGS } from "@/lib/url-tags";

type Tags = OneAdFields["urlTags"];

/** The parameters Meta adds to the address (FR-009): the usual ones with one press, each to be changed, and the whole address under them. */
export function TagsField({ address, tags, error, onChange }: { address: string; tags: Tags; error?: string; onChange: (tags: Tags) => void }) {
  const t = useTranslations("oneAd.tags");
  const typed = tags.filter(({ key, value }) => key.trim() || value.trim());
  const valid = urlTags.safeParse(typed);
  const taken = takenTags(address, tags.length ? typed : USUAL_TAGS);
  const set = (at: number, part: Partial<Tags[number]>) => onChange(tags.map((tag, i) => (i === at ? { ...tag, ...part } : tag)));
  return (
    <div className="grid gap-4">
      <p className="max-w-prose text-sm text-text-secondary">{t("intro")}</p>
      {taken.length > 0 && <p className="max-w-prose text-sm text-warning">{t("taken", { names: taken.join(", ") })}</p>}
      {tags.map((tag, i) => {
        // Told where it is, and only once there is something to judge.
        const wrong = tag.key.trim() !== "" && tag.value.trim() !== "" && !urlTags.safeParse([tag]).success;
        return (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-3 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <Field id={`one-ad-tag-${i}`} label={t("key", { n: i + 1 })} autoComplete="off" spellCheck={false} maxLength={100} value={tag.key} onChange={(e) => set(i, { key: e.target.value })} />
            <div className="max-@xl:col-span-2 max-@xl:row-start-2">
              <Field id={`one-ad-tag-value-${i}`} label={t("value", { n: i + 1 })} autoComplete="off" spellCheck={false} maxLength={MAX_TAGS_LENGTH} value={tag.value} error={wrong ? t("wrong") : undefined} onChange={(e) => set(i, { value: e.target.value })} />
            </div>
            <Button type="button" variant="ghost" size="sm" className="mt-6 max-@xl:col-start-2 max-@xl:row-start-1" onClick={() => onChange(tags.filter((_, at) => at !== i))}>
              {t("remove")}
              <span className="sr-only">: {tag.key || t("key", { n: i + 1 })}</span>
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        {tags.length === 0 && (
          <Button type="button" variant="secondary" size="sm" disabled={addedTags(address, USUAL_TAGS).length === 0} onClick={() => onChange(addedTags(address, USUAL_TAGS))}>
            {t("usual")}
          </Button>
        )}
        {tags.length > 0 && tags.length < MAX_TAGS && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...tags, { key: "", value: "" }])}>
            {t("add")}
          </Button>
        )}
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {typed.length > 0 && valid.success && isHttpsUrl(address) && (
        <div className="grid gap-1">
          <p className="text-xs text-muted-foreground">{t("whole")}</p>
          <p className="font-mono text-xs break-all">{taggedAddress(address, valid.data)}</p>
          <p className="text-xs text-muted-foreground">{t("filled")}</p>
        </div>
      )}
    </div>
  );
}
