"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cardId, focusAfter } from "./browser";
import { STEP } from "./steps";

/** The next cards of a list the server reads; the address keeps how far it is open. */
export function MoreLink({ path, query, shown, of }: { path: string; query: Record<string, string | null>; shown: number; of: number }) {
  const t = useTranslations("inspirations");
  const asked = useRef<number>(null);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (asked.current !== null && shown > asked.current) {
      focusAfter(link.current, cardId(asked.current));
      asked.current = null;
    }
  }, [shown]);
  if (shown >= of) return null;
  const params = new URLSearchParams({ ...Object.fromEntries(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1]))), show: String(shown + STEP) });
  return (
    <Link ref={link} href={`${path}?${params}`} scroll={false} prefetch={false} onClick={() => void (asked.current = shown)} className={buttonVariants({ variant: "secondary", size: "lg", className: "justify-self-start" })}>
      {t("more")}
    </Link>
  );
}
