"use client";

import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type RefObject, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { countryName, placeName } from "@/lib/ad-edit-words";
import type { Place } from "@/lib/ad-edit-text";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";

const MIN_QUERY = 2;
export const placeKey = (place: Pick<Place, "kind" | "key">) => `${place.kind}:${place.key}`;

/** Finds countries, regions, cities and postcodes by name at Meta: the house Combobox's look, with the answers from the server. */
export function PlaceSearch({ accountId, chosen, onAdd, trigger }: { accountId: string; chosen: Place[]; onAdd: (place: Place) => void; trigger: RefObject<HTMLButtonElement | null> }) {
  const t = useTranslations("adEdit.audience");
  const words = useTranslations("changes");
  const locale = useLocale();
  const errorText = useErrorText("adActions");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ q: string; places: Place[]; error: string | null } | null>(null);
  const q = query.trim();

  useEffect(() => {
    if (q.length < MIN_QUERY) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await runLong("searchPlaces", accountId, q);
      if (!stale) setFound(result.ok ? { q, places: result.places, error: null } : { q, places: [], error: result.error });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [accountId, q]);

  const current = q.length >= MIN_QUERY && found?.q === q ? found : null;
  const taken = new Set(chosen.map(placeKey));
  const places = current?.places.filter((p) => !taken.has(placeKey(p))) ?? [];
  const note =
    q.length < MIN_QUERY ? t("searchHint") : !current ? t("searching") : current.error ? errorText(current.error) : places.length === 0 ? t(current.places.length ? "allChosen" : "nothingFound", { query: q }) : null;

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button ref={trigger} type="button" variant="secondary" className="w-fit">
          {t("addPlace")}
        </Button>
      </PopoverTrigger>
      <PopoverContent sideOffset={4} className="w-80 max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={false} label={t("searchLabel")}>
          <div className="flex h-9 items-center gap-2 px-2.5 shadow-[inset_0_-1px_0_var(--border)]">
            <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <Command.Input
              value={query}
              onValueChange={setQuery}
              maxLength={100}
              placeholder={t("searchPlaceholder")}
              className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-placeholder md:text-sm"
            />
          </div>
          <p role="status" className="px-2 py-1.5 text-sm text-text-secondary empty:hidden">
            {note}
          </p>
          <Command.List label={t("results")} className={places.length ? "max-h-72 overflow-y-auto py-1" : undefined}>
            {places.map((place) => (
              <Command.Item
                key={placeKey(place)}
                value={placeKey(place)}
                onSelect={() => {
                  onAdd(place);
                  setOpen(false);
                  setQuery("");
                }}
                className="flex min-h-8 cursor-default items-center justify-between gap-4 px-2 py-1 text-sm outline-hidden select-none data-[selected=true]:bg-accent"
              >
                <span className="min-w-0 break-words">{placeName({ t: words, locale }, place)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{t("placeKind", { kind: place.kind, country: countryName(locale, place.country) ?? "" })}</span>
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
