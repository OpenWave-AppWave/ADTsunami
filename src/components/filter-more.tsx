"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";

/*
 * FilterMore (#41.5, mobile is designed): on a phone the filters beyond search fold behind one "Filtry (n)" button, so
 * the list starts on the first screen; from @xl/main up they are always shown inline and the button is gone. The
 * fields never leave the form (only their display changes), so a LiveFilterForm posts exactly the same parameters
 * either way. `active` is the number of filters set here, shown on the button so a folded filter is never invisible.
 */
export function FilterMore({ active = 0, children }: { active?: number; children: ReactNode }) {
  const t = useTranslations("filters");
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button type="button" variant="secondary" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="@xl/main:hidden">
        <SlidersHorizontal aria-hidden="true" strokeWidth={1.5} />
        {active > 0 ? t("moreCount", { count: active }) : t("more")}
      </Button>
      <div id={id} className={cn("w-full flex-wrap items-end gap-3 @xl/main:contents", open ? "grid" : "hidden")}>
        {children}
      </div>
    </>
  );
}
