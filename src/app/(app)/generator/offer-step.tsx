"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { COPY_ESTIMATE_USD } from "@/lib/ad-generator/constants";
import type { Brief } from "@/lib/ad-generator/schema";
import type { BriefInput } from "@/lib/ad-generator/service";
import { DETAILS } from "@/lib/ad-generator/steps";
import { type Goal, GOALS } from "@/lib/ad-goals";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { saveBriefAction } from "./actions";
import { type AiBlock, AiNotice, Fold, StepBar, useGo } from "./parts";
import { askForTexts } from "./write-next";

const MAX_UPLOAD = 10 * 1024 * 1024;
const SHORT: Partial<Record<(typeof DETAILS)[number], number>> = { offerName: 200, timeToResult: 300, ctaGoal: 300 };
const maxOf = (key: (typeof DETAILS)[number]) => SHORT[key] ?? (key === "proof" ? 2000 : 1000);

export type OfferStart = Omit<BriefInput, "brief" | "goal" | "dropUpload"> & { brief: Brief; goal: Goal };
type Props = {
  id?: string;
  start: OfferStart;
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
  blocked: AiBlock;
};

/** Step 1: the offer in the member's own words, the account, and what the ad should bring. Everything else has a value and sits folded. */
export function OfferStep({ id, start, accounts, unavailable, target, ads, hasUpload = false, savedOffer, handoff, goalGiven = false, hasTexts = false, blocked }: Props) {
  const t = useTranslations("newAd.offer");
  const tg = useTranslations("generator");
  const tt = useTranslations("newAd.target");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const [values, setValues] = useState(start);
  const [file, setFile] = useState<File | null>(null);
  const [dropUpload, setDropUpload] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();
  // An ad saved before its picture was refused is saved again, not made twice.
  const saved = useRef(id);
  const { brief } = values;
  const setBrief = (change: Partial<Brief>) => setValues((v) => ({ ...v, brief: { ...v.brief, ...change } }));
  const into = values.join ? target : null;
  const languageOf = (accountId: string | null) => accounts.find((a) => a.id === accountId)?.language ?? start.brief.language;
  const goalOf = (accountId: string | null) => accounts.find((a) => a.id === accountId)?.goal ?? "leads";
  // The language is asked for only while it is not the account's usual one; it stays where it was opened.
  const [foreign] = useState(brief.language !== languageOf(values.accountId));
  // Another account or name in the list does not ask for other texts.
  const written = (v: OfferStart) => JSON.stringify([v.goal, v.brief, v.referenceAdId, v.referenceCopy]);
  const dirty = file !== null || dropUpload || written(values) !== written(start);
  const accountMissing = accounts.length > 0 && !values.accountId;
  const writes = !blocked && (!hasTexts || dirty);
  const filled = DETAILS.filter((key) => brief[key].trim()).length;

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
      const result = await saveBriefAction(saved.current ?? null, { ...values, dropUpload });
      if (!result.ok) return setError(errorText(result.error));
      saved.current = result.id;
      if (file) {
        const body = new FormData();
        body.set("image", file);
        const response = await fetch(`/api/generator/briefs/${result.id}/reference`, { method: "POST", body }).catch(() => null);
        const uploaded = (await response?.json().catch(() => null)) ?? { ok: false, error: "network" };
        if (!uploaded.ok) return setError(errorText(uploaded.error));
      }
      if (!blocked && (!hasTexts || result.changed || file)) askForTexts(result.id);
      go(`/generator/${result.id}?step=text`);
    });

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !going) submit();
      }}
    >
      <div inert={saving} className="grid content-start gap-6">
        <Textarea
          id="ad-offer"
          label={t("label")}
          help={t("help")}
          placeholder={t("placeholder")}
          rows={6}
          required
          minLength={3}
          maxLength={2000}
          value={brief.offer}
          onChange={(e) => setBrief({ offer: e.target.value })}
        />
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
                <Link href={`/generator/new?${new URLSearchParams({ offer: savedOffer.id, ...(values.accountId && { account: values.accountId }) })}`} className="underline underline-offset-4">
                  {t("startFrom.savedOffer", { name: savedOffer.name })}
                </Link>
              </p>
            )}
            <div className="flex items-end gap-3 [&>div]:flex-1">
              {values.referenceAdId && <AdImage key={values.referenceAdId} adId={values.referenceAdId} image="thumbnail" alt="" className="size-14" />}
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
          <Fold title={t("details.title")} hint={filled ? t("details.filled", { count: filled, of: DETAILS.length }) : blocked ? undefined : t("details.byAi")}>
            <p className="max-w-prose text-sm text-text-secondary">{t("details.intro")}</p>
            <Field id="ad-name" label={t("details.name")} help={t("details.nameHelp")} maxLength={200} autoComplete="off" value={values.name} onChange={(e) => setValues((v) => ({ ...v, name: e.target.value }))} />
            {!foreign && <div className="max-w-60">{language}</div>}
            <div className="grid items-start gap-5 @2xl/main:grid-cols-2">
              {DETAILS.map((key) => {
                const props = { id: `ad-${key}`, label: tg(`fields.${key}`), help: tg(`help.${key}`), maxLength: maxOf(key), value: brief[key], onChange: (e: { target: { value: string } }) => setBrief({ [key]: e.target.value }) };
                return SHORT[key] ? <Field key={key} autoComplete="off" {...props} /> : <Textarea key={key} rows={2} className="min-h-14" {...props} />;
              })}
            </div>
          </Fold>
        </div>
        <FormMessage error={error} />
      </div>
      <StepBar>
        <span className="flex items-center gap-4">
          {writes && <span className="text-xs text-muted-foreground tabular-nums max-sm:hidden">{t("cost", { cost: format.number(COPY_ESTIMATE_USD, { style: "currency", currency: "USD" }) })}</span>}
          <Button type="submit" size="lg" pending={saving || going}>
            {t(writes ? "write" : "next")}
          </Button>
        </span>
      </StepBar>
    </form>
  );
}
