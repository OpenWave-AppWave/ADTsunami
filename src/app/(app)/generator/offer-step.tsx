"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { Button } from "@/components/ui/button";
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { COPY_ESTIMATE_USD } from "@/lib/ad-generator/constants";
import type { Brief } from "@/lib/ad-generator/schema";
import { adoptOffer, type Detail, DETAILS, isAiDetail, type Offer, type OfferKey, offerToKeep, restoredOffer, sameOffer, settleOffer } from "@/lib/ad-generator/steps";
import type { Writing } from "@/lib/ad-generator/writing";
import { type Goal, GOALS } from "@/lib/ad-goals";
import { useErrorText } from "@/lib/error-text";
import { runLeaving, runLong } from "@/lib/run-long";
import { unsavedAdKey } from "@/lib/unsaved-ad";
import { useLongTask } from "@/lib/use-long-task";
import { saveBriefAction } from "./actions";
import { isActive, type Saved, unanswered, useAutosave, useWriting } from "./live";
import { type AiBlock, AiNotice, dropOnward, Elsewhere, Fold, goOnTo, isStaying, RunCost, SaveNote, stayed, stayHere, type Staying, StepBar, takeOnward, Unknown, useGo } from "./parts";

const MAX_UPLOAD = 10 * 1024 * 1024;
const MIN_OFFER = 3;
const SHORT: Partial<Record<Detail, number>> = { offerName: 200, timeToResult: 300, ctaGoal: 300 };
const maxOf = (key: Detail) => SHORT[key] ?? (key === "proof" ? 2000 : 1000);
/** The fields a member can be in with the keyboard, by the end of their element's id. */
const FIELDS: Partial<Record<string, OfferKey>> = { offer: "offer", name: "name", "reference-copy": "referenceCopy", ...Object.fromEntries(DETAILS.map((key) => [key, key])) };

/** Where this tab keeps a step that has no ad yet. A browser that keeps nothing for a page refuses the access itself. */
const unsaved = (memberId: string | undefined, work: (store: Storage, key: string) => void) => {
  try {
    if (memberId) work(sessionStorage, unsavedAdKey(memberId, location.search));
  } catch {
    // Then nothing is kept, as before.
  }
};

type Props = {
  id?: string;
  /** Who is typing an ad that is not saved yet. */
  memberId?: string;
  start: Offer;
  /** What is kept of the step, and what the AI writes for it; none for an ad that is not saved yet. */
  kept?: Writing;
  /** The first hint for the texts of a new ad. */
  hint?: string;
  /** The ad of another advertiser whose idea this one takes up. */
  inspiration?: { id: string; pageName: string } | null;
  accounts: { id: string; name: string; currency: string; language: Brief["language"]; goal: Goal }[];
  /** The name of the account this ad was meant for, when it takes no ads now: the member chooses another. */
  unavailable: string | null;
  /** Names of the campaign and ad set it goes into (`start.join`): they decide the account and the goal. */
  target?: { campaign: string; adset: string | null } | null;
  /** Ads to start from, the best ones first. */
  ads: { id: string; name: string; account: string | null; winner: boolean }[];
  /** The brief has a picture of its own to start from. */
  hasUpload?: boolean;
  /** The account's saved offer, to begin with instead of an empty field. */
  savedOffer?: { id: string; name: string } | null;
  /** Something to start from came with the address: its fold is open and says so. */
  handoff?: "winner" | "refresh" | null;
  /** What the ad is for came with the address: another account does not change it. */
  goalGiven?: boolean;
  hasTexts?: boolean;
  /** One of them is the member's own. */
  hasOwn?: boolean;
  blocked: AiBlock;
};

/** Step 1: the offer in the member's own words, the account, and what the ad should bring. Everything else has a value and sits folded. */
export function OfferStep({ id, memberId, start, kept, hint, inspiration = null, accounts, unavailable, target, ads, hasUpload = false, savedOffer, handoff, goalGiven = false, hasTexts = false, hasOwn = false, blocked }: Props) {
  const t = useTranslations("newAd.offer");
  const tg = useTranslations("generator");
  const tt = useTranslations("newAd.target");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const router = useRouter();
  const { writing, lost, setWriting, change, askNow } = useWriting(id, kept ?? null);
  // What is on screen, and the kept step it started from: the difference is what this page saves.
  const [first] = useState({ typed: start, base: kept?.kept.offer ?? start });
  const [{ typed: values, base }, setBoth] = useState(first);
  // The field the member is in, as it stands there: nothing changes it under their hands.
  const [held, setHeld] = useState<{ key: OfferKey; text: string } | null>(null);
  const [conflicts, setConflicts] = useState<OfferKey[]>([]);
  const [file, setFile] = useState<File | null>(null);
  const [dropUpload, setDropUpload] = useState(false);
  const [dropIdea, setDropIdea] = useState(false);
  const idea = dropIdea ? null : inspiration;
  const [error, setError] = useState(() => isStaying()?.error ?? null);
  const [saving, startSaving] = useLongTask();
  const [asked, startAsking] = useLongTask();
  const [going, go] = useGo();
  // An ad saved before its picture was refused is saved again, not made twice.
  const saved = useRef(id);
  const made = useRef<Offer>(undefined);
  /** It is kept and the page it lives at is on its way: nothing more is typed here. */
  const [leaving, setLeaving] = useState(false);
  const { brief } = values;

  // ---- What others and the AI write meanwhile

  const [seen, setSeen] = useState(writing);
  if (writing !== seen) {
    setSeen(writing);
    if (writing) setBoth((both) => adoptOffer(both.typed, both.base, writing.kept.offer, held?.key ?? null));
  }
  const details = writing?.details ?? null;
  const filling = isActive(details);
  const now = filling ? details.now : null;
  const { filled = null, filledFor = null } = writing?.kept ?? {};
  const touched = (key: Detail) => brief[key].trim() !== base.brief[key].trim();
  const isAi = (key: Detail) => !touched(key) && isAiDetail(brief[key], key, filled);
  const detailShown = (key: Detail) => {
    if (held?.key === key) return held.text;
    return now?.key === key && !touched(key) && (!brief[key] || isAi(key)) ? now.text : brief[key];
  };
  const filledStale = !filling && filledFor !== null && filledFor !== brief.offer.trim() && DETAILS.some(isAi);

  // ---- Keeping what is typed

  const latest = useRef({ values, base });
  /** The idea is let go of on this page, and whether that is kept. */
  const dropping = useRef<"no" | "asked" | "kept">("no");
  const latestFile = useRef(file);
  useEffect(() => {
    latest.current = { values, base };
    latestFile.current = file;
  });
  /** What a save took with it and has had no answer for, or not yet. */
  const onTheWay = useRef<Offer>(undefined);
  const save = async (leaving: boolean): Promise<Saved> => {
    const { values: now, base: from } = latest.current;
    const sent = offerToKeep(now, first.typed, first.base, from);
    const before = onTheWay.current;
    const dropped = dropping.current === "asked";
    if (!id || (!dropped && sameOffer(sent, (leaving && before) || from))) return "saved";
    if (sent.brief.offer.trim().length < MIN_OFFER) return "short";
    onTheWay.current = sent;
    const result = await change(() => runLeaving("saveBrief", id, { ...sent, dropUpload: false, ...(dropped && { inspirationId: null }) }, from, before));
    if (onTheWay.current === sent && !unanswered(result)) onTheWay.current = undefined;
    if (!result.ok) {
      setError(errorText(result.error));
      return "failed";
    }
    setError(null);
    if (dropped) dropping.current = "kept";
    taken(result.kept, result.conflicts, sent);
    return result.conflicts.length ? "conflict" : "saved";
  };
  /** What the server kept of `sent`, on screen without touching what was typed since. */
  const taken = (now: Writing["kept"], left: OfferKey[], sent: Offer) => {
    const next = adoptOffer(latest.current.values, latest.current.base, now.offer, held?.key ?? null, sent);
    latest.current = { values: next.typed, base: next.base };
    setBoth((both) => adoptOffer(both.typed, both.base, now.offer, held?.key ?? null, sent));
    setWriting((w) => w && { ...w, kept: now });
    setConflicts(left);
  };
  const autosave = useAutosave(save);
  // Without an ad to save it in, the step stays in this tab until there is one.
  const [begun] = useState({ id, memberId, start, accounts });
  useEffect(() => {
    if (begun.id) return;
    unsaved(begun.memberId, (store, key) => {
      const kept = store.getItem(key);
      const typed = kept && restoredOffer(kept, begun.start, begun.accounts.map((a) => a.id));
      if (typed) setBoth(({ base }) => ({ typed, base }));
    });
    return dropOnward;
  }, [begun]);
  useEffect(() => {
    if (!id && !saved.current && values !== first.typed) unsaved(memberId, (store, key) => store.setItem(key, JSON.stringify(values)));
  }, [id, memberId, values, first]);
  useEffect(() => {
    const onward = id && takeOnward(id);
    if (onward) go(onward);
  }, [id, go]);
  const setValues = (update: (v: Offer) => Offer) => {
    setBoth((both) => ({ ...both, typed: update(both.typed) }));
    if (id) autosave.later();
  };
  const setBrief = (part: Partial<Brief>) => setValues((v) => ({ ...v, brief: { ...v.brief, ...part } }));
  /** The other words, or this page's own over them. */
  const settle = (mine: boolean) => {
    const other = writing?.kept.offer;
    if (!other) return;
    const next = { typed: mine ? values : settleOffer(values, other, conflicts), base: settleOffer(base, other, conflicts) };
    setBoth(next);
    latest.current = { values: next.typed, base: next.base };
    setConflicts([]);
    void autosave.flush();
  };
  const nameOf = (key: OfferKey) => {
    const names: Partial<Record<OfferKey, string>> = { offer: t("label"), name: t("details.name"), goal: t("goal"), accountId: t("account"), referenceAdId: t("startFrom.ad"), referenceCopy: t("startFrom.copy"), join: t("campaign") };
    return names[key] ?? tg(`fields.${key as Detail}`);
  };

  const into = values.join ? target : null;
  const languageOf = (accountId: string | null) => accounts.find((a) => a.id === accountId)?.language ?? start.brief.language;
  const goalOf = (accountId: string | null) => accounts.find((a) => a.id === accountId)?.goal ?? "leads";
  // The language is asked for only while it is not the account's usual one; it stays where it was opened.
  const [foreign] = useState(brief.language !== languageOf(values.accountId));
  // Another account or name in the list does not ask for other texts.
  const dirty = file !== null || dropUpload || dropIdea || !sameOffer({ ...values, name: base.name, accountId: base.accountId, join: base.join }, base);
  const accountMissing = accounts.length > 0 && !values.accountId;
  const texts = writing?.texts ?? null;
  /** Whether going on asks for texts: there are none, or they are for something else. Ones being written are enough, and so is the member's own: beside it the AI is asked at the next step. */
  const needsTexts = (stale: boolean) => !blocked && !hasOwn && !writing?.own && (isActive(texts) ? texts.stale || stale : stale || !(hasTexts || texts?.versionId));
  const writes = needsTexts(dirty || (!isActive(texts) && (writing?.kept.stale ?? false)));
  // Texts that repeat the other ad are written once more, and paid once more.
  const cost = t(idea ? "costMost" : "cost", { cost: format.number(COPY_ESTIMATE_USD * (idea ? 2 : 1), { style: "currency", currency: "USD" }) });
  const count = DETAILS.filter((key) => brief[key].trim()).length;

  // ---- The details by the AI

  const fillButton = useRef<HTMLButtonElement>(null);
  const goOn = useRef<HTMLButtonElement>(null);
  // Opened where they are written, also when that began before this page, and may be over already.
  const [detailsOpen, setDetailsOpen] = useState(() => filling || (isStaying()?.filling ?? false));
  useEffect(() => {
    const how = isStaying();
    if (!how) return;
    (how.filling ? fillButton : goOn).current?.focus();
    stayed();
  }, []);
  /** Why the picture could not be kept; null when it was, or there is none. */
  const upload = async (briefId: string, file: File | null): Promise<string | null> => {
    if (!file) return null;
    if (file.size > MAX_UPLOAD) return errorText("image_too_large");
    const body = new FormData();
    body.set("image", file);
    const response = await fetch(`/api/generator/briefs/${briefId}/reference`, { method: "POST", body }).catch(() => null);
    const uploaded = (await response?.json().catch(() => null)) ?? { ok: false, error: "network" };
    return uploaded.ok ? null : errorText(uploaded.error);
  };
  /** The ad just saved opens at its own address, whatever went wrong after that: opened again, this page would make another one. */
  const stayAt = (briefId: string, how: Staying) => {
    stayHere(how);
    router.replace(`/generator/${briefId}?step=offer`, { scroll: false });
  };
  const fill = () =>
    startAsking(async () => {
      if (brief.offer.trim().length < MIN_OFFER) return setError(t("details.offerFirst"));
      setError(null);
      if (id) {
        if ((await autosave.flush()) !== "saved") return;
        const result = await change(() => runLong("startWriting", id, "details"));
        if (!result.ok) return setError(errorText(result.error));
        setDetailsOpen(true);
        return askNow();
      }
      // Kept first: from now on it has an address of its own, to come back to.
      if (!(await keepNew()) || !saved.current) return;
      let failed = await upload(saved.current, file);
      if (!failed) {
        const started = await runLong("startWriting", saved.current, "details");
        if (!started.ok) failed = errorText(started.error);
      }
      // What was typed or added meanwhile goes along; from here on nothing more is.
      flushSync(() => setLeaving(true));
      const more = latestFile.current;
      if (!(await keepNew())) return setLeaving(false);
      if (more !== file) failed = (await upload(saved.current, more)) ?? failed;
      stayAt(saved.current, { filling: true, error: failed });
    });
  /** What only the first save brings: the idea it starts from and its notes; later just that the member wants it no more. */
  const ideaToKeep = () => (saved.current ? dropIdea && { inspirationId: null } : { ...(idea && { inspirationId: idea.id }), ...(hint && !dropIdea && { hint }) });
  /** Keeps an ad that has no address yet as it stands now: once made, only what changed since. */
  const keepNew = async (): Promise<boolean> => {
    const { values: sent } = latest.current;
    const before = made.current;
    if (before && sameOffer(sent, before) && !dropUpload && !dropIdea) return true;
    const result = await saveBriefAction(saved.current ?? null, { ...sent, dropUpload, ...ideaToKeep() }, before);
    if (!result.ok) return (setError(errorText(result.error)), false);
    saved.current = result.id;
    unsaved(memberId, (store, key) => store.removeItem(key));
    // Against what this page sent: a name the ad got by itself is not one the member cleared.
    made.current = sent;
    return true;
  };

  const language = (
    <Control id="ad-language" label={tg("fields.language")}>
      <Select
        id="ad-language"
        value={brief.language}
        onValueChange={(value) => setBrief({ language: value as Brief["language"] })}
        options={[
          { value: "pl", label: tg("languages.pl") },
          { value: "en", label: tg("languages.en") },
        ]}
      />
    </Control>
  );

  const submit = () =>
    startSaving(async () => {
      if (accountMissing) return setError(t("accountNeeded"));
      setError(null);
      if (file && file.size > MAX_UPLOAD) return setError(errorText("image_too_large"));
      if (id) await autosave.flush();
      const { values: now, base: from } = latest.current;
      // The account on screen is taken by going on; a campaign that is out of reach stays, and the fourth step says so.
      const sent = id ? { ...now, join: offerToKeep(now, first.typed, first.base, from).join } : now;
      const result = await change(() => saveBriefAction(saved.current ?? null, { ...sent, dropUpload, ...ideaToKeep() }, id ? from : made.current, onTheWay.current));
      if (!result.ok) return setError(errorText(result.error));
      saved.current = result.id;
      unsaved(memberId, (store, key) => store.removeItem(key));
      if (id) taken(result.kept, result.conflicts, sent);
      if (result.conflicts.length) return;
      const refused = await upload(result.id, file);
      if (refused && id) return setError(refused);
      if (refused) {
        setLeaving(true);
        return stayAt(result.id, { filling: false, error: refused });
      }
      // The text step says what is wrong when they cannot be written.
      if (needsTexts(result.kept.stale || file !== null)) await runLong("startWriting", result.id, "texts");
      const next = `/generator/${result.id}?step=text`;
      if (id) return go(next);
      goOnTo(next);
      go(`/generator/${result.id}?step=offer`, "replace");
    });
  const { flush, state } = autosave;

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onFocus={(e) => {
        const key = FIELDS[e.target.id.replace(/^ad-/, "")];
        const { value } = e.target as Partial<HTMLInputElement>;
        if (key && value !== undefined) setHeld({ key, text: value });
      }}
      onBlur={() => {
        setHeld(null);
        if (writing) setBoth((both) => adoptOffer(both.typed, both.base, writing.kept.offer, null));
        if (state === "saving") void flush();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !going) submit();
      }}
    >
      <div inert={saving || leaving} className="grid content-start gap-6">
        <Textarea
          id="ad-offer"
          label={t("label")}
          help={t("help")}
          placeholder={t("placeholder")}
          rows={6}
          required
          minLength={MIN_OFFER}
          maxLength={2000}
          value={brief.offer}
          onChange={(e) => setBrief({ offer: e.target.value })}
        />
        {idea && (
          <div className="grid max-w-prose justify-items-start gap-1 text-sm">
            <p className="[overflow-wrap:anywhere]">{t("idea.from", { name: idea.pageName })}</p>
            <p className="text-text-secondary">{t("idea.help")}</p>
            <Button type="button" variant="link" className="px-0" onClick={() => {
                setDropIdea(true);
                dropping.current = "asked";
                if (id) autosave.later();
              }}>
              {t("idea.drop")}
            </Button>
          </div>
        )}
        {into && (
          <p className="flex max-w-prose flex-wrap items-center gap-x-4 gap-y-1 text-sm text-text-secondary">
            <span className="min-w-0 [overflow-wrap:anywhere]">{tt(into.adset ? "adset" : "campaign", { campaign: into.campaign, adset: into.adset ?? "" })}</span>
            <Button type="button" variant="link" className="px-0" onClick={() => setValues((v) => ({ ...v, join: null }))}>
              {tt("elsewhere")}
            </Button>
          </p>
        )}
        <div className="grid items-start gap-5 @xl/main:grid-cols-2">
          {!into && accounts.length > 0 && (accounts.length > 1 || unavailable) && (
            <Control id="ad-account" label={t("account")}>
              <Select
                id="ad-account"
                invalid={accountMissing && error !== null}
                aria-describedby={accountMissing ? "ad-account-gone" : undefined}
                value={values.accountId ?? ""}
                onValueChange={(accountId) => {
                  const own = brief.language === languageOf(values.accountId);
                  // An ad that is kept already has its goal; a new one takes the account's until a member picks another.
                  const usual = !id && !goalGiven && values.goal === goalOf(values.accountId);
                  setValues((v) => ({ ...v, accountId, ...(own && { brief: { ...v.brief, language: languageOf(accountId) } }), ...(usual && { goal: goalOf(accountId) }) }));
                }}
                options={accounts.map((a) => ({ value: a.id, label: a.name, hint: a.currency, text: `${a.name} (${a.currency})` }))}
              />
            </Control>
          )}
          {foreign && language}
        </div>
        {accountMissing && (
          <p id="ad-account-gone" className="max-w-prose text-sm text-warning">
            {t("accountGone", { name: unavailable ?? "" })}
          </p>
        )}
        {accounts.length === 0 && (
          <p className="max-w-prose text-sm text-warning">
            {t("noAccount")}{" "}
            <Link href="/accounts" className="text-foreground underline underline-offset-4">
              {t("toAccounts")}
            </Link>
          </p>
        )}
        {!into && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t("goal")}</legend>
            <div className="grid gap-3 @xl/main:grid-cols-2">
              {GOALS.map((goal) => (
                <label
                  key={goal}
                  className={cn(
                    "flex min-h-11 cursor-pointer items-start gap-3 rounded-sm p-3 text-sm",
                    values.goal === goal ? "shadow-[inset_0_0_0_2px_var(--foreground)]" : "shadow-[inset_0_0_0_1px_var(--border)] hover:shadow-[inset_0_0_0_1px_var(--input)]",
                  )}
                >
                  <Radio name="ad-goal" className="mt-0.5" aria-label={t(`goals.${goal}`)} aria-describedby={`ad-goal-${goal}`} checked={values.goal === goal} onChange={() => setValues((v) => ({ ...v, goal }))} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="font-medium">{t(`goals.${goal}`)}</span>
                    <span id={`ad-goal-${goal}`} className="text-text-secondary">
                      {t(`goalHelp.${goal}`)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {blocked && <AiNotice blocked={blocked} />}

        <div>
          <Fold title={t("startFrom.title")} hint={values.referenceAdId || hasUpload ? t("startFrom.chosen") : undefined} open={Boolean(handoff)}>
            <p className="max-w-prose text-sm text-text-secondary">{t(handoff === "refresh" ? "startFrom.refresh" : "startFrom.intro")}</p>
            {savedOffer && (
              <p className="text-sm">
                <Link href={`/generator/new?${new URLSearchParams({ offer: savedOffer.id, ...(idea && { inspiration: idea.id }), ...(values.accountId && { account: values.accountId }) })}`} className="underline underline-offset-4">
                  {t("startFrom.savedOffer", { name: savedOffer.name })}
                </Link>
              </p>
            )}
            <div className="flex items-end gap-3 [&>div]:flex-1">
              {values.referenceAdId && <AdImage small key={values.referenceAdId} adId={values.referenceAdId} image="thumbnail" alt="" className="size-14" />}
              <Control id="ad-reference" label={t("startFrom.ad")}>
                <Combobox
                  id="ad-reference"
                  value={values.referenceAdId ?? ""}
                  onValueChange={(adId) => setValues((v) => ({ ...v, referenceAdId: adId || null }))}
                  options={[{ value: "", label: t("startFrom.none") }, ...ads.map((a) => ({ value: a.id, label: a.name, hint: a.winner ? t("startFrom.winner") : (a.account ?? undefined) }))]}
                />
              </Control>
            </div>
            {!values.referenceAdId && (
              <>
                <Control id="ad-reference-file" label={t("startFrom.upload")} help={t("startFrom.uploadHelp")}>
                  <Input id="ad-reference-file" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="ad-reference-file-help" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="py-1 file:cursor-pointer" />
                </Control>
                {hasUpload && !file && (
                  <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
                    <Checkbox checked={dropUpload} onChange={(e) => setDropUpload(e.target.checked)} />
                    {t("startFrom.drop")}
                  </label>
                )}
              </>
            )}
            <Textarea id="ad-reference-copy" label={t("startFrom.copy")} help={t("startFrom.copyHelp")} rows={3} maxLength={5000} value={values.referenceCopy} onChange={(e) => setValues((v) => ({ ...v, referenceCopy: e.target.value }))} />
          </Fold>
          {!blocked && (
            <div className="grid justify-items-start gap-3 border-t border-border py-4">
              {filledStale && <p className="max-w-prose text-sm text-warning">{t("details.stale")}</p>}
              {details?.state === "failed" && !asked && (
                <div role="alert" className="max-w-prose text-sm">
                  <p className="text-destructive">{errorText(details.error ?? "generic")}</p>
                  <p className="text-text-secondary">
                    {t("details.writtenStays")} <RunCost run={details} />
                  </p>
                </div>
              )}
              <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2">
                <Button ref={fillButton} type="button" variant="secondary" pending={asked || filling} onClick={fill}>
                  {t(details?.state === "failed" ? "details.retry" : filledStale || (filled && Object.keys(filled).length) ? "details.fillAgain" : "details.fill")}
                </Button>
                {!filling && <p className="max-w-prose flex-1 basis-56 text-xs text-muted-foreground">{t("details.fillHelp")}</p>}
              </div>
              <div className="w-full">
                {filling && lost && <Unknown />}
                <TideProgress active={filling && !lost} label={t("details.filling")} expect={t("details.expect")} />
              </div>
            </div>
          )}
          <Fold open={detailsOpen} onToggle={setDetailsOpen} title={t("details.title")} hint={count ? t("details.filled", { count, of: DETAILS.length }) : undefined}>
            <p className="max-w-prose text-sm text-text-secondary">{t("details.intro")}</p>
            <Field id="ad-name" label={t("details.name")} help={t("details.nameHelp")} maxLength={200} autoComplete="off" value={values.name} onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))} />
            {!foreign && <div className="max-w-60">{language}</div>}
            <div className="grid items-start gap-5 @2xl/main:grid-cols-2">
              {DETAILS.map((key) => {
                const help = tg(`help.${key}`);
                const props = {
                  id: `ad-${key}`,
                  label: tg(`fields.${key}`),
                  help: isAi(key) ? t(filledStale ? "details.byAiBefore" : "details.byAi", { help }) : help,
                  maxLength: maxOf(key),
                  value: detailShown(key),
                  onChange: (e: { target: { value: string } }) => {
                    setHeld({ key, text: e.target.value });
                    setBrief({ [key]: e.target.value });
                  },
                };
                return SHORT[key] ? <Field key={key} autoComplete="off" {...props} /> : <Textarea key={key} rows={2} className="min-h-14 field-sizing-content" {...props} />;
              })}
            </div>
          </Fold>
        </div>
        {conflicts.length > 0 && (
          <Elsewhere onTheirs={() => settle(false)} onMine={() => settle(true)}>
            {t("changedElsewhere", { fields: format.list(conflicts.map(nameOf)) })}
          </Elsewhere>
        )}
        <FormMessage error={error} />
        {/* The bar has no room for it on a phone. */}
        {writes && <p className="text-xs text-muted-foreground tabular-nums sm:hidden">{cost}</p>}
      </div>
      <StepBar>
        <span className="flex items-center gap-4">
          <SaveNote state={state} />
          {writes && <span className="text-xs text-muted-foreground tabular-nums max-sm:hidden">{cost}</span>}
          <Button ref={goOn} type="submit" size="lg" pending={saving || going}>
            {t(writes ? "write" : "next")}
          </Button>
        </span>
      </StepBar>
    </form>
  );
}
