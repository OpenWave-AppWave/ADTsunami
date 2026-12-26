"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { flushSync } from "react-dom";
import { EmptyState } from "@/components/empty-state";
import { Field } from "@/components/field";
import { FilterMore } from "@/components/filter-more";
import { TideProgress } from "@/components/tide-progress";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { LibraryFound, LibraryState } from "@/lib/ad-library";
import { LIBRARY_ORDERS, type LibraryAd, type LibraryOrder, libraryQuery, type LibraryQuery, orderAds } from "@/lib/ad-library-rows";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { libraryMarksAction } from "./actions";
import { cardId, focusAfter } from "./browser";
import { type Change, LibraryCards } from "./cards";
import { Reading } from "./head";
import { LibraryProblem } from "./problem";

type Problem = { error: string; until: string | null };
type Answer = { ads: LibraryAd[]; cursor: string | null; problem: Problem | null; at: number };

const EXAMPLES = ["one", "two", "three"] as const;
const STATUSES = ["active", "ended"] as const;
const MEDIAS = ["all", "image", "video"] as const;
const DEFAULTS = libraryQuery.parse({});
const KEPT_MS = 30 * 60_000;

// Every question counts against the hour's limit, so one that was answered is not asked again on the way back to the
// page: what was loaded stays in this tab, and a question still on its way is waited for.
let kept: Record<string, Answer> = {};
const onTheWay = new Map<string, Promise<LibraryFound>>();
function ask(query: LibraryQuery, cursor: string | null) {
  const key = JSON.stringify([query, cursor]);
  const before = onTheWay.get(key);
  if (before) return before;
  const asked = runLong("searchLibrary", query, cursor).finally(() => onTheWay.delete(key));
  onTheWay.set(key, asked);
  return asked;
}
const added = (answer: Answer | undefined, found: LibraryFound): Answer => {
  const { ads = [], cursor = null } = answer ?? {};
  if (!found.ok) return { ads, cursor, problem: { error: found.error, until: found.until ?? null }, at: Date.now() };
  const known = new Set(ads.map((ad) => ad.id));
  return { ads: [...ads, ...found.ads.filter((ad) => !known.has(ad.id))], cursor: found.cursor, problem: null, at: Date.now() };
};

/** The address of a search; what is as usual stays out of it. */
function addressOf(query: LibraryQuery, order: LibraryOrder) {
  const params = new URLSearchParams();
  for (const key of ["q", "country", "status", "media", "language"] as const) if (query[key] && query[key] !== DEFAULTS[key]) params.set(key, query[key]);
  if (order !== LIBRARY_ORDERS[0]) params.set("order", order);
  return params.size ? `/inspirations?${params}` : "/inspirations";
}

type Props = { query: LibraryQuery; firstOrder: LibraryOrder; blocked: LibraryState["blocked"]; today: string; countries: { value: string; label: string }[]; languages: { value: string; label: string }[] };

export function LibrarySearch({ query, firstOrder, blocked, today, countries, languages }: Props) {
  const t = useTranslations("inspirations.search");
  const all = useTranslations("inspirations");
  const errorText = useErrorText();
  const router = useRouter();
  const key = JSON.stringify(query);
  const [form, setForm] = useState({ key, typed: query });
  const { typed } = form.key === key ? form : { typed: query };
  if (form.key !== key) setForm({ key, typed: query });
  const set = (part: Partial<LibraryQuery>) => setForm((f) => ({ ...f, typed: { ...f.typed, ...part } }));
  const [order, setOrder] = useState(firstOrder);
  const [answers, setAnswers] = useState(() => Object.fromEntries(Object.entries(kept).filter(([, a]) => a.ads.length > 0 && Date.now() - a.at < KEPT_MS)));
  useEffect(() => {
    kept = answers;
  }, [answers]);
  const answer = answers[key];
  const ads = answer?.ads ?? [];
  const [navigating, startNavigating] = useTransition();
  const [adding, startAdding] = useLongTask();
  const results = useRef<HTMLHeadingElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);

  // The address asks: a link to a search, the browser's Back and the button all end here. Asked twice, `ask` waits for the same answer.
  const missing = Boolean(query.q) && !answer;
  useEffect(() => {
    if (!missing) return;
    void ask(JSON.parse(key), null).then((found) => setAnswers((all) => ({ ...all, [key]: added(undefined, found) })));
  }, [missing, key]);
  /** Asks the question on the screen once more. */
  const again = () => setAnswers((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== key)));

  // Meanwhile somebody may have saved or followed something on another page: our database knows, Meta is not asked.
  const [opened] = useState(() => [...new Set(Object.values(answers).flatMap((a) => a.ads.map((ad) => ad.id)))].slice(0, 1000));
  useEffect(() => {
    if (!opened.length) return;
    void libraryMarksAction(opened)
      .then((marks) => setAnswers((all) => Object.fromEntries(Object.entries(all).map(([k, a]) => [k, { ...a, ads: a.ads.map((ad) => ({ ...ad, ...marks[ad.id] })) }]))))
      .catch(() => {});
  }, [opened]);

  const go = (next: LibraryQuery) => {
    if (!next.q) return;
    if (JSON.stringify(next) !== key) return startNavigating(() => router.push(addressOf(next, order), { scroll: false }));
    // The same question again: a new try when it failed, else what it brought.
    if (answer?.problem && !ads.length) again();
    else results.current?.focus();
  };
  const next = { ...typed, q: typed.q.trim() };
  const changed = Boolean(query.q && next.q) && JSON.stringify(next) !== key;
  const active = (["country", "status", "media", "language"] as const).filter((name) => typed[name] !== DEFAULTS[name]).length;
  const change: Change = (update) => setAnswers((all) => Object.fromEntries(Object.entries(all).map(([k, a]) => [k, { ...a, ads: a.ads.map(update) }])));
  const more = () =>
    startAdding(async () => {
      if (!answer?.cursor) return;
      const found = await ask(query, answer.cursor);
      // The new cards are there before one of them takes the focus.
      flushSync(() => setAnswers((all) => ({ ...all, [key]: added(all[key], found) })));
      if (found.ok) focusAfter(moreButton.current, cardId(ads.length));
    });

  // Only the question on the screen: another one on its way hides nothing.
  const busy = navigating || missing;
  const wrongWords = answer?.problem?.error === "library_words" && !changed;
  // Without a key there is nothing to search with.
  if (blocked?.error === "library_no_key" && !ads.length) return <LibraryProblem {...blocked} />;

  return (
    <div className="grid gap-8">
      <form
        role="search"
        aria-label={t("form")}
        // Words sent or typed before the page is awake count as well: the browser sends them itself, or the field has them.
        action="/inspirations"
        className="grid gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          // Also while another search runs: the new words take its place on the screen.
          if (!navigating) go({ ...next, q: (new FormData(e.currentTarget).get("q") as string).trim() });
        }}
      >
        <div className="grid gap-2">
          {/* The button stands on the line of the field, whatever the help under it takes. */}
          <div className="grid max-w-3xl grid-cols-[minmax(0,1fr)_auto] gap-x-2">
            <Field
              id="library-words"
              name="q"
              type="search"
              label={t("label")}
              help={t("help")}
              error={wrongWords ? errorText("library_words") : undefined}
              fieldSize="lg"
              maxLength={500}
              autoComplete="off"
              required
              value={typed.q}
              onChange={(e) => set({ q: e.target.value })}
            />
            {/* Not `pending`: it holds on for half a second and would swallow an Enter for the next words. The water below says it. */}
            <Button type="submit" size="lg" className="mt-[1.625rem]">
              {t("submit")}
            </Button>
          </div>
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-text-secondary">
            {t("examples")}
            {EXAMPLES.map((example) => (
              <Button key={example} type="button" variant="link" className="px-0" onClick={() => !navigating && go({ ...next, q: t(`example.${example}`) })}>
                {t(`example.${example}`)}
              </Button>
            ))}
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <FilterMore active={active}>
            <div className="grid min-w-0 gap-1.5 @xl/main:w-60">
              <Label htmlFor="library-country">{t("country")}</Label>
              <Combobox id="library-country" value={typed.country} allValue={DEFAULTS.country} markActive onValueChange={(country) => set({ country: country as LibraryQuery["country"] })} options={countries} />
            </div>
            <div className="grid min-w-0 gap-1.5 @xl/main:w-44">
              <Label htmlFor="library-status">{t("status")}</Label>
              <Select id="library-status" value={typed.status} allValue={DEFAULTS.status} markActive onValueChange={(status) => set({ status: status as LibraryQuery["status"] })} options={STATUSES.map((value) => ({ value, label: t(`statuses.${value}`) }))} />
            </div>
            <div className="grid min-w-0 gap-1.5 @xl/main:w-44">
              <Label htmlFor="library-media">{t("media")}</Label>
              <Select id="library-media" value={typed.media} allValue={DEFAULTS.media} markActive onValueChange={(media) => set({ media: media as LibraryQuery["media"] })} options={MEDIAS.map((value) => ({ value, label: t(`medias.${value}`) }))} />
            </div>
            <div className="grid min-w-0 gap-1.5 @xl/main:w-44">
              <Label htmlFor="library-language">{t("language")}</Label>
              <Combobox id="library-language" value={typed.language} markActive onValueChange={(language) => set({ language })} options={languages} />
            </div>
          </FilterMore>
          <p role="status" className="basis-full text-sm text-text-secondary empty:hidden">
            {changed && !navigating ? t("changed") : null}
          </p>
        </div>
      </form>

      <TideProgress active={busy} label={t("searching")} expect={t("expect")} className="max-w-3xl" />
      <p role="status" className="sr-only">
        {busy || !answer ? null : wrongWords ? errorText("library_words") : !answer.problem && t("done", { count: ads.length })}
      </p>

      {!busy && !query.q && blocked && <LibraryProblem {...blocked} />}
      {!busy && !query.q && (
        <EmptyState
          title={t("start.title")}
          description={t("start.body")}
          options={[
            { key: "competitors", title: t("start.competitors"), description: t("start.competitorsBody"), href: "/inspirations/competitors" },
            { key: "saved", title: t("start.saved"), description: t("start.savedBody"), href: "/inspirations/saved" },
          ]}
        />
      )}

      {!busy && answer?.problem && !ads.length && !wrongWords && <LibraryProblem {...answer.problem} onRetry={again} />}
      {!busy && answer && !answer.problem && !ads.length && <EmptyState title={t("none.title")} description={t("none.body")} />}
      {!busy && ads.length > 0 && (
        <section aria-labelledby="library-found" className="grid gap-5">
          <div className="grid gap-3">
            <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
              <h2 id="library-found" ref={results} tabIndex={-1} className="text-base font-medium tabular-nums outline-none">
                {t("found", { count: ads.length })}
              </h2>
              <div className="grid gap-1.5">
                <Label htmlFor="library-order">{t("order")}</Label>
                <Select
                  id="library-order"
                  className="w-52"
                  value={order}
                  onValueChange={(value) => {
                    setOrder(value as LibraryOrder);
                    // Only the address: the ads are here already.
                    window.history.replaceState(null, "", addressOf(query, value as LibraryOrder));
                  }}
                  options={LIBRARY_ORDERS.map((value) => ({ value, label: t(`orders.${value}`) }))}
                />
              </div>
            </div>
            <Reading>{answer?.cursor && t("orderNote")}</Reading>
          </div>
          <LibraryCards ads={orderAds(ads, order)} change={change} today={today} heading="library-found" />
          {/* The button stays: once the time has come, the next page is asked for again. */}
          {answer?.problem && <LibraryProblem {...answer.problem} />}
          {answer?.cursor && (
            <Button type="button" variant="secondary" size="lg" ref={moreButton} className="justify-self-start" pending={adding} onClick={more}>
              {all("more")}
            </Button>
          )}
          <TideProgress active={adding} label={t("searching")} expect={t("expect")} className="max-w-3xl" />
        </section>
      )}
    </div>
  );
}
