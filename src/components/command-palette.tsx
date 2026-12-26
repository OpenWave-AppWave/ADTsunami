"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { PaletteDialog, PaletteGroup, PaletteItem, PaletteNote, PaletteTrigger } from "@/components/command-palette-frame";
import { heldBack } from "@/components/leave-guard";
import { ANALYSIS_PAGES, CAMPAIGN_PAGES, NAV_GROUPS } from "@/components/nav-links";
import { fold } from "@/lib/fold";

// Pages by name only: the palette draws no icons (an icon beside a word that already says it is decoration).
type Page = { href: string; key: (typeof NAV_GROUPS)[number]["items"][number]["key"] | (typeof CAMPAIGN_PAGES | typeof ANALYSIS_PAGES)[number]["key"] | "account" };
const PAGES: Page[] = [...NAV_GROUPS.flatMap((g): readonly Page[] => g.items), ...CAMPAIGN_PAGES, ...ANALYSIS_PAGES, { href: "/account", key: "account" }];

const noSubscribe = () => () => {};

/**
 * Ctrl+K / Cmd+K: go to any page. The look is the design system's palette frame. `listen`: only one instance on the
 * page answers the shortcut (the shell renders a trigger in the sidebar and one in the narrow top bar).
 */
export function CommandPalette({ listen = true, compact = false }: { listen?: boolean; compact?: boolean }) {
  const t = useTranslations("palette");
  const nav = useTranslations("nav");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.userAgent), () => false);

  useEffect(() => {
    if (!listen) return;
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [listen]);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }

  function go(href: string) {
    onOpenChange(false);
    if (!heldBack(href)) router.push(href);
  }

  const q = fold(query.trim());
  // Also by what is found there under another name: the messages list those words per page.
  const pages = PAGES.filter((p) => fold(`${nav(p.key)} ${t.has(`words.${p.key}`) ? t(`words.${p.key}`) : ""}`).includes(q));

  return (
    <PaletteDialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={<PaletteTrigger label={t("open")} shortcut={mac ? "⌘ K" : "Ctrl K"} keyshortcuts={mac ? "Meta+K" : "Control+K"} compact={compact} />}
      title={t("title")}
      label={t("label")}
      placeholder={t("placeholder")}
      query={query}
      onQueryChange={setQuery}
    >
      <PaletteNote empty>{t("empty")}</PaletteNote>
      {pages.length > 0 && (
        <PaletteGroup heading={t("pages")}>
          {pages.map(({ href, key }) => (
            <PaletteItem key={href} value={`page:${href}`} onSelect={() => go(href)}>
              {nav(key)}
            </PaletteItem>
          ))}
        </PaletteGroup>
      )}
    </PaletteDialog>
  );
}
