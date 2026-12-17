"use client";

import { Command } from "cmdk";
import { Search, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { NAV_GROUPS } from "@/components/nav-links";
import { Button } from "@/components/ui/button";

type Page = (typeof NAV_GROUPS)[number]["items"][number] | { href: "/account"; key: "account"; icon: typeof UserRound };
const PAGES: Page[] = [...NAV_GROUPS.flatMap((g): readonly Page[] => g.items), { href: "/account", key: "account", icon: UserRound }];

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const noSubscribe = () => () => {};

/** Ctrl+K / Cmd+K: go to any page. */
export function CommandPalette() {
  const t = useTranslations("palette");
  const nav = useTranslations("nav");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const mac = useSyncExternalStore(noSubscribe, () => /Mac|iPhone|iPad/.test(navigator.userAgent), () => false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }

  function go(href: string) {
    onOpenChange(false);
    router.push(href);
  }

  const q = fold(query.trim());
  const pages = PAGES.filter((p) => fold(nav(p.key)).includes(q));

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Trigger asChild>
        <Button
          variant="ghost"
          aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
          className="h-9 gap-2 border border-border bg-field px-2.5 text-text-secondary shadow-xs sm:w-64 sm:justify-start sm:px-3"
        >
          <Search aria-hidden="true" />
          <span className="sr-only sm:not-sr-only">{t("open")}</span>
          <kbd aria-hidden="true" className="ml-auto hidden rounded-sm border border-border bg-muted px-1.5 font-sans text-xs font-medium sm:inline">
            {mac ? "⌘ K" : "Ctrl K"}
          </kbd>
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-(--scrim) backdrop-blur-[4px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content
          aria-describedby={undefined}
          className="glass-float fixed top-[12dvh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          <Dialog.Title className="sr-only">{t("title")}</Dialog.Title>
          <Command
            label={t("label")}
            shouldFilter={false}
            loop
            className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground"
          >
            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Command.Input
                value={query}
                onValueChange={setQuery}
                maxLength={100}
                placeholder={t("placeholder")}
                className="h-12 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-hidden placeholder:text-muted-foreground"
              />
            </div>
            <Command.List className="max-h-[min(60dvh,26rem)] scroll-py-2 overflow-y-auto p-2">
              <Command.Empty className="px-2 py-6 text-center text-sm text-text-secondary">{t("empty")}</Command.Empty>
              {pages.length > 0 && (
                <Command.Group heading={t("pages")}>
                  {pages.map(({ href, key, icon: Icon }) => (
                    <Command.Item
                      key={href}
                      value={`page:${href}`}
                      onSelect={() => go(href)}
                      className="flex min-w-0 cursor-default items-center gap-2.5 rounded-md px-2 py-2 text-sm text-text-secondary data-[selected=true]:bg-accent data-[selected=true]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0"
                    >
                      <Icon aria-hidden="true" />
                      {nav(key)}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
