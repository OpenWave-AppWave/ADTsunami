"use client";

import { GitCompare } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

// The breakdown's row checkboxes name this form (`form="stats-compare"`).
const TICKS_FORM = "stats-compare";
const ticked = () => [...document.querySelectorAll<HTMLInputElement>(`input[form="${TICKS_FORM}"]:checked`)].map((i) => i.value);

/**
 * "Compare" for two ticked breakdown rows of one level (feature 016): opens the comparison of A (the upper ticked row)
 * and B over the period shown. The row checkboxes belong to this form through their `form` attribute.
 */
export function CompareTicks({ kind, since, until }: { kind: "campaign" | "adset" | "ad"; since: string; until: string }) {
  const t = useTranslations("stats.breakdown.compare");
  const router = useRouter();
  const [count, setCount] = useState(0);
  useEffect(() => {
    const recount = (e?: Event) => {
      if (!e || (e.target as HTMLInputElement).form?.id === TICKS_FORM) setCount(ticked().length);
    };
    recount();
    document.addEventListener("change", recount);
    return () => document.removeEventListener("change", recount);
  }, [kind]);
  return (
    <form
      id={TICKS_FORM}
      className="flex flex-wrap items-center gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const [a, b] = ticked();
        if (a && b) router.push(`/compare?${new URLSearchParams({ kind, a, b, from: since, to: until })}`);
      }}
    >
      <Button type="submit" variant="secondary" size="sm" disabled={count !== 2}>
        <GitCompare aria-hidden />
        {t("button")}
      </Button>
      <span role="status" className="text-xs text-text-secondary">
        {count === 2 ? t("ready") : count > 2 ? t("tooMany", { count }) : t("pick", { count })}
      </span>
    </form>
  );
}
