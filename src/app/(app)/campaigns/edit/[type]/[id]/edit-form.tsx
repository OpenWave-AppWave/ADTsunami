"use client";

import { X } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useRef, useState } from "react";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { Panel } from "@/components/panel";
import { SegmentedControl } from "@/components/segmented-control";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox, Radio, Switch } from "@/components/ui/checkbox";
import { hitClass } from "@/components/ui/control";
import { Select } from "@/components/ui/select";
// Types only: the server module stays out of the browser bundle.
import type { EditForm as Form } from "@/lib/ad-edit";
import { type Bid, BID_STRATEGIES, type EditChange, type EditValues, type Place, PLACEMENTS } from "@/lib/ad-edit-text";
import { accountTime, bidText, changeLines, placeName } from "@/lib/ad-edit-words";
import { useErrorText } from "@/lib/error-text";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { Refusal, type Refused } from "../../../refusal";
import { unanswered } from "../../../use-preview";
import { placeKey, PlaceSearch } from "./place-search";

type Strategy = Bid["strategy"];
type Review = { key: string; name: string; changes: EditChange[]; learning: boolean };

const AUTOMATIC: Strategy = "LOWEST_COST_WITHOUT_CAP";
const takesAmount = (strategy: Strategy | undefined) => strategy === "LOWEST_COST_WITH_BID_CAP" || strategy === "COST_CAP";
const takesRoas = (strategy: Strategy | undefined) => strategy === "LOWEST_COST_WITH_MIN_ROAS";
const ALL_PLACEMENTS = Object.entries(PLACEMENTS).flatMap(([platform, positions]) => positions.map((position) => `${platform}:${position}`));
// Meta takes a radius of 17 to 80 km around a city.
const RADII = [17, 20, 30, 40, 50, 60, 70, 80];

/** The settings of one campaign or ad set as a form; "Review changes" lists what differs from Meta, and only that is saved. */
export function EditForm({ form, back }: { form: Form; back: string }) {
  const { type, id, can, kept, account, values: initial } = form;
  const t = useTranslations("adEdit");
  const words = useTranslations("changes");
  const common = useTranslations("common");
  const errorText = useErrorText("adActions");
  const format = useFormatter();
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const submit = useRef<HTMLButtonElement>(null);
  const addPlace = useRef<HTMLButtonElement>(null);

  const [name, setName] = useState(initial.name);
  const [start, setStart] = useState(initial.start ?? "");
  const [end, setEnd] = useState(initial.end ?? "");
  const [endless, setEndless] = useState(initial.end === null);
  const [strategy, setStrategy] = useState(initial.bid?.strategy);
  const [amount, setAmount] = useState(initial.bid?.amount ?? "");
  const [roas, setRoas] = useState(initial.bid?.roas ?? "");
  const [audience, setAudience] = useState(initial.audience);
  const [ages, setAges] = useState<[string, string]>([String(initial.audience?.ageMin ?? ""), String(initial.audience?.ageMax ?? "")]);
  const [automatic, setAutomatic] = useState(initial.placements === null);
  const [picked, setPicked] = useState(initial.placements ?? ALL_PLACEMENTS);

  const [review, setReview] = useState<Review | null>(null);
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [checking, startChecking] = useLongTask();
  const [saving, startSaving] = useLongTask();

  /** The bid as it would be sent; "invalid" when its limit cannot be read. */
  const bidValue = (): Bid | null | "invalid" => {
    if (can.bid === "none" || !strategy) return initial.bid;
    if (can.bid === "release") return strategy === initial.bid?.strategy ? initial.bid : { strategy, amount: null, roas: null };
    const units = majorToMetaAmount(amount, account.currency);
    const ratio = roas.trim().replace(",", ".");
    if ((takesAmount(strategy) && units === null) || (takesRoas(strategy) && !/^\d{1,4}(\.\d{1,4})?$/.test(ratio))) return "invalid";
    return { strategy, amount: takesAmount(strategy) && units !== null ? metaAmountToMajor(units, account.currency) : null, roas: takesRoas(strategy) ? ratio : null };
  };

  /** What the form says, or the code of the first field that cannot be read; Meta's rules are checked on the server. */
  const read = (): EditValues | string => {
    if (!name.trim()) return "name_invalid";
    if (can.end && !endless && !end) return "end_missing";
    const bid = bidValue();
    if (bid === "invalid") return "bid_invalid";
    if (can.audience && !ages.every((age) => /^\d{1,2}$/.test(age.trim()))) return "age_invalid";
    return {
      name: name.trim(),
      start: can.start ? start || null : initial.start,
      end: can.end ? (endless ? null : end) : initial.end,
      bid,
      audience: can.audience && audience ? { ...audience, ageMin: Number(ages[0]), ageMax: Number(ages[1]) } : initial.audience,
      placements: can.placements ? (automatic ? null : picked) : initial.placements,
    };
  };

  const check = async (told: Refused | null = null) => {
    const values = read();
    if (typeof values === "string") return setRefused({ error: values });
    setRefused(null);
    const result = await runLong("previewEdit", type, id, values);
    if (!result.ok) {
      setOpen(false);
      return setRefused(result);
    }
    setReview(result);
    setRefused(told);
    setOpen(true);
  };
  const save = () =>
    startSaving(async () => {
      if (!review) return;
      setRefused(null);
      const result = await runLong("applyEdit", { key: review.key, type, id });
      if (result.ok) {
        toast({ title: t("saved", { name: name.trim() }) });
        router.push(back);
        return;
      }
      // Meta's values moved or the review ran out: the dialog lists the changes against what is there now.
      if (result.error === "changed_meanwhile" || result.error === "preview_expired") return check(result);
      setRefused(result);
      // The key was used up: back to the form, with everything still typed in.
      if (!unanswered(result.error)) setOpen(false);
    });

  const wrong = (...codes: string[]) => (refused && !open && codes.includes(refused.error) ? errorText(refused.error) : undefined);
  const editAudience = (change: Partial<NonNullable<EditValues["audience"]>>) => audience && setAudience({ ...audience, ...change });
  const editPlace = (place: Place, change: Partial<Place>) => audience && editAudience({ places: audience.places.map((p) => (p === place ? { ...p, ...change } : p)) });
  const pick = (code: string, on: boolean) => setPicked(ALL_PLACEMENTS.filter((c) => (c === code ? on : picked.includes(c))));

  const section = (key: string, title: string, children: ReactNode, description?: ReactNode) => (
    <Panel aria-labelledby={`edit-${key}-title`} title={<span id={`edit-${key}-title`}>{title}</span>} description={description} bodyClassName="grid gap-5">
      {children}
    </Panel>
  );
  const quiet = (text: string) => <p className="max-w-prose text-sm text-text-secondary">{text}</p>;
  const choice = (group: string, checked: boolean, onChoose: () => void, title: string, help: string) => (
    <label key={title} className="flex cursor-pointer items-start gap-3 text-sm">
      <Radio name={`edit-${group}`} className="mt-0.5" checked={checked} onChange={onChoose} />
      <span className="grid gap-0.5">
        {title}
        <span className="max-w-prose text-xs text-muted-foreground">{help}</span>
      </span>
    </label>
  );

  const strategies = can.bid === "full" ? BID_STRATEGIES : BID_STRATEGIES.filter((s) => s === initial.bid?.strategy || s === AUTOMATIC);
  const limit = (can.bid === "full" || can.bid === "amount") && (
    <>
      {takesAmount(strategy) && (
        <Field
          id="edit-bid-amount"
          label={t("bid.amount", { strategy: strategy as string, currency: account.currency })}
          inputMode="decimal"
          autoComplete="off"
          maxLength={20}
          value={amount}
          error={wrong("bid_invalid")}
          onChange={(e) => setAmount(e.target.value)}
          className="max-w-48 tabular-nums"
        />
      )}
      {takesRoas(strategy) && (
        <Field id="edit-bid-roas" label={t("bid.roas")} help={t("bid.roasHelp")} inputMode="decimal" autoComplete="off" maxLength={10} value={roas} error={wrong("bid_invalid")} onChange={(e) => setRoas(e.target.value)} className="max-w-48 tabular-nums" />
      )}
    </>
  );
  const keptAudience = (["interests", "audiences", "excluded", "otherPlaces"] as const).filter((k) => kept[k] > 0).map((k) => t(`kept.${k}`, { count: kept[k] }));
  const lines = review ? changeLines({ t: words, format, locale }, review.changes, account.currency) : [];

  return (
    <form
      noValidate
      aria-label={t("title", { type })}
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!checking) startChecking(() => check());
      }}
    >
      {/* What is being checked stays as it is until the review answers. */}
      <div inert={checking} className="grid gap-5">
        <Panel aria-label={t("name")} bodyClassName="pt-4">
          <Field id="edit-name" label={t("name")} autoComplete="off" maxLength={255} required value={name} error={wrong("name_invalid")} onChange={(e) => setName(e.target.value)} />
        </Panel>

        {type === "adset" &&
          section(
            "dates",
            t("sections.dates"),
            <div className="grid items-start gap-5 @xl/main:grid-cols-2">
              {can.start ? (
                <DateField id="edit-start" name="edit-start" mode="datetime" label={t("dates.start")} value={start} onValueChange={setStart} error={wrong("start_passed", "start_in_past", "date_invalid")} />
              ) : (
                quiet(initial.start ? t("dates.started", { date: accountTime(format, initial.start) }) : t("dates.startLocked"))
              )}
              {can.end ? (
                <div className="grid gap-3">
                  {!endless && <DateField id="edit-end" name="edit-end" mode="datetime" label={t("dates.end")} value={end} onValueChange={setEnd} min={start.slice(0, 10) || undefined} error={wrong("end_missing", "end_too_early", "end_required")} />}
                  {can.endRemovable ? (
                    <label className="flex w-fit cursor-pointer items-center gap-3 text-sm">
                      <Checkbox checked={endless} onChange={(e) => setEndless(e.target.checked)} />
                      {t("dates.endless")}
                    </label>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("dates.endNeeded")}</p>
                  )}
                </div>
              ) : (
                quiet(initial.end ? t("dates.endLocked", { date: accountTime(format, initial.end) }) : t("dates.endlessLocked"))
              )}
            </div>,
            t("dates.zone", { zone: account.timeZone }),
          )}

        {section(
          "bid",
          t("sections.bid"),
          can.bid === "none" ? (
            <div className="grid gap-1">
              {initial.bid && <p className="text-sm">{bidText({ t: words, format }, initial.bid, account.currency)}</p>}
              {quiet(t("bid.locked", { type }))}
            </div>
          ) : can.bid === "amount" ? (
            <>
              <div className="grid gap-1">
                {strategy && <p className="text-sm">{words(`edit.bids.${strategy}`)}</p>}
                {quiet(t("bid.fromCampaign"))}
              </div>
              {limit}
            </>
          ) : (
            <>
              <fieldset className="grid gap-3">
                <legend className="sr-only">{t("bid.legend")}</legend>
                {strategies.map((s) => choice("bid", strategy === s, () => setStrategy(s), words(`edit.bids.${s}`), t(`bid.help.${s}`)))}
              </fieldset>
              {can.bid === "release" && strategies.length > 1 && quiet(t("bid.release"))}
              {limit}
            </>
          ),
        )}

        {type === "adset" &&
          section(
            "audience",
            t("sections.audience"),
            can.audience && audience ? (
              <>
                <div role="group" aria-labelledby="edit-places-label" className="grid gap-2">
                  <p id="edit-places-label" className="text-sm font-medium">
                    {t("audience.places")}
                  </p>
                  {audience.places.length > 0 && (
                    <ul className="flex flex-wrap gap-2">
                      {audience.places.map((place) => {
                        const label = placeName({ t: words, locale }, { ...place, radius: null });
                        const radii = place.radius === null || RADII.includes(place.radius) ? RADII : [...RADII, place.radius].sort((a, b) => a - b);
                        return (
                          <li key={placeKey(place)} className="flex min-h-8 max-w-full items-center gap-1 rounded-sm pl-2 text-sm shadow-[inset_0_0_0_1px_var(--input)]">
                            <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                            {place.kind === "city" && (
                              <Select
                                variant="quiet"
                                className="shrink-0"
                                aria-label={t("audience.radius", { name: label })}
                                value={place.radius === null ? "" : String(place.radius)}
                                onValueChange={(v) => editPlace(place, { radius: v ? Number(v) : null })}
                                options={[{ value: "", label: t("audience.cityOnly") }, ...radii.map((km) => ({ value: String(km), label: t("audience.km", { km }) }))]}
                              />
                            )}
                            <button
                              type="button"
                              aria-label={t("audience.removePlace", { name: label })}
                              onClick={() => {
                                editAudience({ places: audience.places.filter((p) => p !== place) });
                                addPlace.current?.focus();
                              }}
                              className={`${hitClass} grid size-8 shrink-0 place-items-center text-muted-foreground hover:text-foreground`}
                            >
                              <X aria-hidden className="size-3.5" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  <PlaceSearch accountId={account.id} chosen={audience.places} onAdd={(place) => editAudience({ places: [...audience.places, place] })} trigger={addPlace} />
                  {wrong("place_required", "place_unknown", "radius_invalid") && <p className="text-xs text-destructive">{wrong("place_required", "place_unknown", "radius_invalid")}</p>}
                </div>
                <div role="group" aria-label={t("audience.age")} className="grid gap-1.5">
                  <div className="grid max-w-xs grid-cols-2 gap-5">
                    {([0, 1] as const).map((i) => (
                      <Field
                        key={i}
                        id={`edit-age-${i}`}
                        label={t(i === 0 ? "audience.ageMin" : "audience.ageMax")}
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={2}
                        value={ages[i]}
                        aria-invalid={wrong("age_invalid", "age_advantage") ? true : undefined}
                        aria-describedby="edit-age-help"
                        onChange={(e) => setAges(i === 0 ? [e.target.value, ages[1]] : [ages[0], e.target.value])}
                        className="tabular-nums"
                      />
                    ))}
                  </div>
                  <p id="edit-age-help" className={wrong("age_invalid", "age_advantage") ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                    {wrong("age_invalid", "age_advantage") ?? t("audience.ageHelp")}
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <p className="text-sm font-medium">{t("audience.gender")}</p>
                  <SegmentedControl
                    label={t("audience.gender")}
                    value={audience.gender}
                    onValueChange={(gender) => editAudience({ gender: gender as "all" | "men" | "women" })}
                    items={(["all", "women", "men"] as const).map((value) => ({ value, label: words(`edit.genders.${value}`) }))}
                  />
                </div>
                <label className="flex w-fit cursor-pointer items-start gap-3 text-sm">
                  <Switch className="mt-0.5" checked={audience.advantage} onChange={(e) => editAudience({ advantage: e.target.checked })} />
                  <span className="grid gap-0.5">
                    {t("audience.advantage")}
                    <span className="max-w-prose text-xs text-muted-foreground">{t("audience.advantageHelp")}</span>
                  </span>
                </label>
                {keptAudience.length > 0 && <p className="text-xs text-muted-foreground">{t("kept.line", { items: format.list(keptAudience) })}</p>}
              </>
            ) : (
              quiet(t("audience.locked"))
            ),
          )}

        {type === "adset" &&
          section(
            "placements",
            t("sections.placements"),
            can.placements ? (
              <>
                <fieldset className="grid gap-3">
                  <legend className="sr-only">{t("sections.placements")}</legend>
                  {choice("placements", automatic, () => setAutomatic(true), t("placements.automatic"), t("placements.automaticHelp"))}
                  {choice("placements", !automatic, () => setAutomatic(false), t("placements.picked"), t("placements.pickedHelp"))}
                </fieldset>
                {!automatic && (
                  <div className="grid gap-x-8 gap-y-5 @xl/main:grid-cols-2">
                    {Object.entries(PLACEMENTS).map(([platform, positions]) => (
                      <fieldset key={platform} className="grid content-start gap-2">
                        <legend className="mb-2 text-sm font-medium">{words(`edit.platforms.${platform as "facebook"}`)}</legend>
                        {positions.map((position) => {
                          const code = `${platform}:${position}`;
                          return (
                            <label key={code} className="flex w-fit cursor-pointer items-start gap-3 py-0.5 text-sm">
                              <Checkbox className="mt-0.5" checked={picked.includes(code)} onChange={(e) => pick(code, e.target.checked)} />
                              {words(`edit.positions.${code.replace(":", ".") as "facebook.feed"}`)}
                            </label>
                          );
                        })}
                      </fieldset>
                    ))}
                  </div>
                )}
                {wrong("placement_required") && <p className="text-xs text-destructive">{wrong("placement_required")}</p>}
                {!automatic && kept.otherPlacements > 0 && <p className="text-xs text-muted-foreground">{t("kept.placements", { count: kept.otherPlacements })}</p>}
              </>
            ) : (
              quiet(t("placements.locked"))
            ),
          )}

        {type === "campaign" && (
          <p className="text-sm text-text-secondary">
            {t.rich("onAdsets", {
              link: (chunks) => (
                <Link href={`/campaigns?${new URLSearchParams({ account: account.id, level: "adset", campaign: id })}`} className="underline underline-offset-4 hover:text-foreground">
                  {chunks}
                </Link>
              ),
            })}
          </p>
        )}
      </div>

      <div className="grid gap-3">
        <TideProgress active={checking} label={t("review.checking")} expect={t("review.checkingExpect")} />
        {!open && <Refusal refused={refused} />}
        <div className="flex flex-wrap gap-2">
          <Button ref={submit} type="submit" pending={checking}>
            {t("review.open")}
          </Button>
          <Link href={back} className={buttonVariants({ variant: "ghost" })}>
            {common("cancel")}
          </Link>
        </div>
      </div>

      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (next || saving) return;
          setOpen(false);
          setRefused(null);
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto data-[size=default]:sm:max-w-2xl"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            submit.current?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("review.title", { name: review?.name ?? name })}</AlertDialogTitle>
            <AlertDialogDescription>{t("review.description", { count: lines.length })}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* Focusable so that a long list scrolls from the keyboard. */}
          <div role="group" aria-label={t("review.list")} tabIndex={0} className="grid max-h-[max(12rem,100dvh-24rem)] gap-5 overflow-y-auto">
            {lines.map((line) => (
              <section key={line.label} aria-label={line.label} className="grid gap-1.5 text-sm">
                <h3 className="font-medium">{line.label}</h3>
                <dl className="grid grid-cols-2 gap-x-6">
                  <div className="grid min-w-0 content-start gap-0.5">
                    <dt className="text-xs text-muted-foreground">{t("review.before")}</dt>
                    <dd className="[overflow-wrap:anywhere] text-text-secondary tabular-nums">{line.before}</dd>
                  </div>
                  <div className="grid min-w-0 content-start gap-0.5">
                    <dt className="text-xs text-muted-foreground">{t("review.after")}</dt>
                    <dd className="[overflow-wrap:anywhere] tabular-nums">{line.after}</dd>
                  </div>
                </dl>
              </section>
            ))}
          </div>
          {review?.learning && <p className="text-sm text-warning">{t("review.learning")}</p>}
          <TideProgress active={saving} label={t("review.saving")} />
          <Refusal refused={refused} />
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={saving}>
              {t("review.keepEditing")}
            </AlertDialogCancel>
            <Button type="button" pending={saving} onClick={save}>
              {t("review.save")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
