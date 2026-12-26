"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { CAMPAIGN_PAGES } from "@/components/nav-links";
import { SectionTabs } from "@/components/section-tabs";

/**
 * The tabs under the header of `/campaigns` and the pages that moved under it from the menu. On a phone they scroll: the
 * current one is brought into view, and an edge with more behind it fades.
 */
export function CampaignTabs() {
  const t = useTranslations("campaigns.sections");
  const box = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const row = box.current?.querySelector("ul");
    if (!row) return;
    const look = () => setMore({ left: row.scrollLeft > 1, right: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 });
    const current = row.querySelector<HTMLElement>("[aria-current=page]");
    if (current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.offsetWidth) / 2;
    // Also looks for the first time.
    const resized = new ResizeObserver(look);
    resized.observe(row);
    row.addEventListener("scroll", look, { passive: true });
    return () => {
      resized.disconnect();
      row.removeEventListener("scroll", look);
    };
  }, []);
  const fade = more.left || more.right ? `linear-gradient(to right, ${more.left ? "transparent, black 2.5rem" : "black"}, ${more.right ? "black calc(100% - 2.5rem), transparent" : "black"})` : undefined;
  return (
    <div ref={box} style={{ maskImage: fade }}>
      <SectionTabs
        label={t("label")}
        tabs={[{ href: "/campaigns", label: t("campaigns") }, ...CAMPAIGN_PAGES.map(({ href, key }) => ({ href, label: t(key) }))]}
      />
    </div>
  );
}
