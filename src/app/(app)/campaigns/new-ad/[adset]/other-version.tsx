"use client";

import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { nextOf } from "./versions";

/**
 * "Another version" of a field: the ones that are there come one after another, for nothing. It keeps its place, disabled
 * when there is no other, so that a paid button (beside it, once the last one is shown) never comes under the pointer.
 */
export function OtherVersion({ what, all, own = [], current, disabled, onPick, more }: { what: string; all: string[]; /** Which of them the member wrote. */ own?: string[]; current: string; disabled: boolean; onPick: (version: string) => void; more: { label: string; price: number; pending: boolean; onPress: () => void } | null }) {
  const t = useTranslations("oneAd.versions");
  const format = useFormatter();
  const at = all.indexOf(current);
  const next = nextOf(all, current);
  if (!all.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Button type="button" variant="secondary" size="sm" disabled={disabled || next === undefined || next === current} onClick={() => next !== undefined && onPick(next)}>
        {t("other")}
        <span className="sr-only">: {what}</span>
      </Button>
      <span role="status" className="text-xs text-muted-foreground tabular-nums empty:hidden">
        {at < 0 ? t("ready", { count: all.length }) : all.length > 1 && t(own.includes(current) ? "ownOf" : "of", { n: at + 1, of: all.length })}
      </span>
      {more && at === all.length - 1 && (
        <Button type="button" variant="secondary" size="sm" pending={more.pending} disabled={disabled} onClick={more.onPress}>
          {t("paid", { label: more.label, price: format.number(more.price, { style: "currency", currency: "USD" }) })}
          <span className="sr-only">: {what}</span>
        </Button>
      )}
    </div>
  );
}
