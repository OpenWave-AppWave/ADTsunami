"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { takeAdPictureAction } from "@/app/(app)/generator/actions";
import { FormLook } from "@/app/(app)/generator/form-look";
import { type Saved, unanswered, useAutosave, useLive } from "@/app/(app)/generator/live";
import { OtherPictures } from "@/app/(app)/generator/other-pictures";
import { type AiBlock, Elsewhere, Fold, SaveNote, StepBar, Unknown, useGo } from "@/app/(app)/generator/parts";
import { AdPreview } from "@/components/ad-preview";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useLeaveGuard } from "@/components/leave-guard";
import { useOwnVideos, VideoCell, VideoUpload } from "@/components/own-videos";
import { Panel } from "@/components/panel";
import { PhotoUpload } from "@/components/photo-upload";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { LIMITS } from "@/lib/ad-generator/enforce";
import type { Summary } from "@/lib/ad-generator/flow";
import { AI_FIELDS, type AiField, aiMayFill, ctaOf, MAX_OWN, type Missing, missingOf, type OneAd, type OneAdField, type OneAdFields, oneAdFields, type OneAdStart, type OwnWords } from "@/lib/ad-generator/one-ad-view";
import { adoptFields, CTA_CODES, same } from "@/lib/ad-generator/steps";
import { GOAL_CTAS } from "@/lib/ad-goals";
import { CHAT_APPS, CHAT_LIMITS } from "@/lib/ad-publish-plan";
import { useErrorText } from "@/lib/error-text";
import { isHttpsUrl } from "@/lib/lead-form";
import { oneAdLink } from "@/lib/new-ad-link";
import { runLeaving, runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useSendingKey } from "@/lib/use-sending-key";
import { ConfirmRemove } from "../../../integrations/meta-form";
import { CreateDialog } from "./create-dialog";
import { OtherVersion } from "./other-version";
import { OverwriteDialog } from "./overwrite-dialog";
import { TagsField } from "./tags-field";
import { versionsOf } from "./versions";

type Props = { start: OneAdStart; blocks: { texts: AiBlock; pictures: AiBlock }; /** A lead form made for this ad a moment ago. */ newForm: string | null };
/** The fields that are one text. */
type WordKey = "description" | "texts" | "headlines" | "addition" | "websiteUrl" | "greeting" | "name";
const wordIn = (fields: OneAdFields, key: WordKey) => (key === "texts" || key === "headlines" ? fields[key][0] : fields[key]);
const withWord = (fields: OneAdFields, key: WordKey, word: string): OneAdFields => ({ ...fields, [key]: key === "texts" || key === "headlines" ? [word] : word });
/** As they are kept: a parameter's row nobody has filled yet is only on the screen, and what cannot be stored is left out as on the server. */
const toKeep = (fields: OneAdFields): OneAdFields => {
  const kept = { ...fields, urlTags: fields.urlTags.filter(({ key, value }) => key.trim() || value.trim()) };
  return oneAdFields.safeParse(kept).data ?? kept;
};
const sameFields = (a: OneAdFields, b: OneAdFields) => (Object.keys(a) as OneAdField[]).every((key) => same(a[key], b[key]));

/** Where a member is sent for what is missing, in the order of the screen. */
const PLACES: [OneAdField, string][] = [
  ["media", "one-ad-media"],
  ["texts", "one-ad-text"],
  ["headlines", "one-ad-headline"],
  ["formId", "one-ad-form"],
  ["websiteUrl", "one-ad-site"],
  ["urlTags", "one-ad-tags"],
  ["greeting", "one-ad-greeting"],
  ["questions", "one-ad-question-0"],
  ["pageId", "one-ad-page"],
  ["instagramId", "one-ad-page"],
];
/** Errors whose words speak of "it": the ad set. */
const ABOUT_ADSET = ["adset_gone", "adset_dynamic", "adset_ended", "adset_other_page", "target_goal"];
type OrderAt = "all" | "texts" | "headlines" | "media";

/** What another plan of the same ad says otherwise, by field. */
const changedIn = (before: Summary["plan"], now: Summary["plan"]): OneAdField[] => {
  const parts: Partial<Record<OneAdField, (plan: Summary["plan"]) => unknown>> = {
    texts: (p) => p.primaryText,
    headlines: (p) => p.headline,
    addition: (p) => p.description,
    cta: (p) => p.cta,
    media: (p) => [p.imageId, p.video?.id],
    pageId: (p) => p.pageId,
    instagramId: (p) => p.instagramId,
    formId: (p) => p.form,
    websiteUrl: (p) => p.websiteUrl,
    urlTags: (p) => p.urlTags,
    greeting: (p) => p.chat?.greeting,
    questions: (p) => p.chat?.questions,
    name: (p) => p.adName,
  };
  return (Object.keys(parts) as OneAdField[]).filter((key) => JSON.stringify(parts[key]?.(before)) !== JSON.stringify(parts[key]?.(now)));
};

/** What goes with another Page: its Instagram, form and address. */
const onPage = (page: Props["start"]["pages"][number], typed: OneAdFields, goal: Props["start"]["goal"]): Partial<OneAdFields> => ({
  pageId: page.id,
  instagramId: page.instagram?.id ?? null,
  ...(goal === "leads" && { formId: page.forms.length === 1 ? page.forms[0].id : null, websiteUrl: page.websiteUrl }),
  ...((goal === "traffic" || goal === "sales") && !typed.websiteUrl.trim() && { websiteUrl: /^https:\/\/www\.facebook\.com\/\d+$/.test(page.websiteUrl) ? "" : page.websiteUrl }),
});

/** The screen, opened anew when the member starts over. */
export function OneAdScreen(props: Props) {
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [opening, open] = useTransition();
  const startOver = () =>
    open(() => {
      router.replace(oneAdLink(props.start.adset.id));
      router.refresh();
      setRound((n) => n + 1);
    });
  return <OneAdForm key={round} {...props} opening={opening} onStartOver={startOver} />;
}

/** One ad for an ad set, everything on one screen: by hand, by the AI, or both (feature 035); the ad beside it as people see it. */
function OneAdForm({ start, blocks, newForm, opening, onStartOver }: Props & { opening: boolean; onStartOver: () => void }) {
  const { goal, adset, account, pages, prices, chatApp } = start;
  const t = useTranslations("oneAd");
  const tn = useTranslations("newAd");
  const tg = useTranslations("generator");
  const errorOf = useErrorText("oneAd");
  /** An error in words; one that says why the ad set takes no ad names it first. */
  const errorText = (error: string) => (ABOUT_ADSET.includes(error) ? `${t("refusedNamed", { adset: adset.name })} ${errorOf(error)}` : errorOf(error));
  const format = useFormatter();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });

  const [draftId, setDraftId] = useState(start.draft?.id ?? null);
  const id = useRef(draftId);
  const { now: ad, lost, setNow: setAd, change, askNow } = useLive<OneAd>(draftId ? `/api/generator/briefs/${draftId}/one-ad` : undefined, start.draft, (now) => now?.busy ?? false);
  const [first] = useState(() => {
    const base = start.draft?.fields ?? start.prefilled;
    const page = newForm ? pages.find((p) => p.forms.some((form) => form.id === newForm)) : undefined;
    return { base, typed: page ? { ...base, ...(page.id !== base.pageId && onPage(page, base, goal)), formId: newForm } : base };
  });
  // What is on the screen, and the kept fields it started from: the difference is what this page saves.
  const [{ typed, base }, setBoth] = useState(first);
  // The field the member is in, as it stands there: nothing changes it under their hands.
  const [held, setHeld] = useState<{ key: WordKey; text: string } | null>(null);
  const [conflicts, setConflicts] = useState<OneAdField[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);

  // ---- What the AI and other tabs do meanwhile

  const [seen, setSeen] = useState(ad);
  if (ad !== seen) {
    setSeen(ad);
    if (ad) setBoth((both) => adoptFields(both.typed, both.base, ad.fields, held?.key ?? null));
  }
  const run = ad?.run ?? null;
  const writing = run?.state === "waiting" || run?.state === "writing";
  const pictures = ad?.pictures ?? [];
  const drawing = Boolean(run?.pictureNext) || pictures.some((p) => p.status === "pending");
  const busy = writing || drawing;
  /** The AI's words as they come, in a field it fills and nobody has touched since. */
  const coming = (key: AiField) => writing && run.text !== null && run.into.includes(key) && same(typed[key], base[key]);
  const shown = (key: WordKey) => {
    if (held?.key === key) return held.text;
    if (run?.text && key === "texts" && coming("texts")) return run.text.primaryText;
    if (run?.text && key === "headlines" && coming("headlines")) return run.text.headline;
    if (run?.text && key === "addition" && coming("addition")) return run.text.description;
    return wordIn(typed, key);
  };

  // ---- Keeping what is filled

  const latest = useRef({ typed, base, ad });
  useEffect(() => {
    latest.current = { typed, base, ad };
  });
  const onTheWay = useRef<OneAdFields>(undefined);
  /** A picture or an order needs the draft, also one with nothing typed in it yet. */
  const needed = useRef(false);
  // The member's own words, put aside before a version or the AI goes over them; every save adds them to the draft's.
  const [aside, setAside] = useState<OwnWords>({ texts: [], headlines: [] });
  const own = { texts: [...aside.texts, ...(ad?.own.texts ?? [])], headlines: [...aside.headlines, ...(ad?.own.headlines ?? [])] };
  const putAside = useRef(aside);
  const putOwnAside = (keys: readonly AiField[]) => {
    for (const key of ["texts", "headlines"] as const) {
      const words = latest.current.typed[key][0].trim();
      if (!keys.includes(key) || !words || writtenBy(key).includes(words) || own[key].includes(words)) continue;
      putAside.current = { ...putAside.current, [key]: [words, ...putAside.current[key]].slice(0, MAX_OWN) };
      needed.current = true;
    }
    setAside(putAside.current);
    // At once, before anything stands in their place: the page may be closed right after the press.
    if (needed.current) {
      later();
      void flush();
    }
  };
  const writtenBy = (key: "texts" | "headlines") => (ad?.versions ?? []).map((v) => (key === "texts" ? v.primaryText : v.headline).trim());
  const save = async (leaving: boolean): Promise<Saved> => {
    const { base: from } = latest.current;
    const sent = toKeep(latest.current.typed);
    const before = onTheWay.current;
    if (!needed.current && sameFields(sent, (leaving && before) || from)) return "saved";
    onTheWay.current = sent;
    const added = putAside.current;
    const result = await change(() => runLeaving("saveOneAd", { id: id.current, adsetId: adset.id }, sent, from, before ?? from, added));
    if (onTheWay.current === sent && !unanswered(result)) onTheWay.current = undefined;
    if (!result.ok) {
      setSaveError(errorText(result.error));
      return "failed";
    }
    setSaveError(null);
    // Kept with the draft now; more may have been put aside since.
    const left = { texts: putAside.current.texts.filter((words) => !added.texts.includes(words)), headlines: putAside.current.headlines.filter((words) => !added.headlines.includes(words)) };
    needed.current = left.texts.length + left.headlines.length > 0;
    putAside.current = left;
    setAside(left);
    id.current = result.ad.id;
    setDraftId(result.ad.id);
    // On the screen without touching what was typed since.
    const next = adoptFields(latest.current.typed, latest.current.base, result.ad.fields, null, sent);
    latest.current = { ...next, ad: result.ad };
    setBoth((both) => adoptFields(both.typed, both.base, result.ad.fields, held?.key ?? null, sent));
    setAd(result.ad);
    setConflicts(result.conflicts);
    return result.conflicts.length ? "conflict" : "saved";
  };
  const { state, later, flush, drop } = useAutosave(save);
  const set = (part: Partial<OneAdFields>) => {
    setBoth((both) => ({ ...both, typed: { ...both.typed, ...part } }));
    later();
  };
  /** Everything typed is kept, and there is a draft; null when it could not be. */
  const keep = async (): Promise<OneAd | null> => {
    if (!id.current) {
      needed.current = true;
      later();
    }
    return (await flush()) === "saved" ? latest.current.ad : null;
  };
  /** The other words, or this page's own over them. */
  const settle = (mine: boolean) => {
    const other = ad?.fields;
    if (!other) return;
    const theirs = Object.fromEntries(conflicts.map((key) => [key, other[key]]));
    setBoth((both) => {
      const next = { typed: mine ? both.typed : { ...both.typed, ...theirs }, base: { ...both.base, ...theirs } };
      latest.current = { ...latest.current, ...next };
      return next;
    });
    setConflicts([]);
    later();
  };
  // A form that was just made is chosen, and the address does not choose it again after a reload.
  useEffect(() => {
    if (!newForm) return;
    const url = new URL(location.href);
    url.searchParams.delete("form");
    window.history.replaceState(null, "", url);
    if (first.typed !== first.base) later();
  }, [newForm, first, later]);

  const word = (key: WordKey) => ({
    value: shown(key),
    onFocus: () => setHeld({ key, text: shown(key) }),
    onBlur: () => {
      setHeld(null);
      if (ad) setBoth((both) => adoptFields(both.typed, both.base, ad.fields, null));
      if (state === "saving") void flush();
    },
    onChange: (e: { target: { value: string } }) => {
      setHeld({ key, text: e.target.value });
      setBoth((both) => ({ ...both, typed: withWord(both.typed, key, e.target.value) }));
      later();
    },
  });

  // ---- What the AI is asked for

  const [ordering, startOrdering] = useLongTask();
  const [stopping, startStopping] = useLongTask();
  const [orderError, setOrderError] = useState<{ at: OrderAt; text: string } | null>(null);
  const [asking, setAsking] = useState<{ fields: AiField[]; run: number; open: boolean }>({ fields: [], run: 0, open: false });
  const [prepareButton, setPrepareButton] = useState<HTMLButtonElement | null>(null);
  const sending = useSendingKey();
  const order = async (at: OrderAt, what: "all" | "texts" | "picture", over: AiField[]) => {
    setOrderError(null);
    const wanted = JSON.stringify([what, over]);
    putOwnAside(over);
    const kept = await keep();
    if (!kept) return;
    const result = await change(() => runLong("orderOneAd", kept.id, { key: sending.take(wanted), what, over }));
    if (!result.ok) {
      // Without an answer it may have gone through, and then it is found by its key.
      if (!unanswered(result) && result.error !== "pictures_sending") sending.drop();
      return setOrderError({ at, text: errorText(result.error) });
    }
    sending.done(wanted);
    setAd(result.ad);
    askNow();
  };
  const media = typed.media;
  /** The fields the AI can be asked to fill here. */
  const fillable = AI_FIELDS.filter((field) => (field !== "media" || prices.picture !== null) && (field !== "cta" || GOAL_CTAS[goal].length > 1));
  const priceOf = (over: AiField[]) => (prices.texts ?? 0) + (prices.picture !== null && (over.includes("media") || aiMayFill(typed, ad?.by ?? {}, "media")) ? prices.picture : 0);
  const prepare = () => {
    if (typed.description.trim().length < 3) {
      setOrderError({ at: "all", text: errorText("description_required") });
      return document.getElementById("one-ad-description")?.focus();
    }
    startOrdering(async () => {
      const kept = await keep();
      if (!kept) return;
      const theirs = fillable.filter((field) => !aiMayFill(kept.fields, kept.by, field));
      const nothing = fillable.every((field) => field === "cta" || theirs.includes(field));
      if (nothing || theirs.some((field) => kept.by[field] === "corrected")) return setAsking((a) => ({ fields: theirs.filter((field) => field !== "cta" || kept.by.cta), run: a.run + 1, open: true }));
      await order("all", "all", []);
    });
  };
  const stop = () =>
    startStopping(async () => {
      if (!id.current) return;
      const result = await change(() => runLong("stopOneAd", id.current as string));
      if (result.ok) setAd(result.ad);
      else setOrderError({ at: "all", text: errorText(result.error) });
      askNow();
    });

  const others = (key: "texts" | "headlines") => {
    const all = versionsOf(writtenBy(key), own[key]);
    const current = typed[key][0].trim();
    return (
      <>
        <OtherVersion
          what={t(`fields.${key}`)}
          all={all}
          own={own[key]}
          current={current}
          disabled={busy || ordering}
          onPick={(version) => {
            putOwnAside([key]);
            set({ [key]: [version] });
          }}
          more={prices.texts === null ? null : { label: t("versions.write"), price: prices.texts, pending: ordering, onPress: () => startOrdering(() => order(key, "texts", [key])) }}
        />
        {orderError?.at === key && <FormMessage error={orderError.text} />}
      </>
    );
  };

  // ---- The picture or the film

  const [uploaded, setUploaded] = useState<string[]>([]);
  const known = [...uploaded.filter((image) => !pictures.some((p) => p.id === image)).map((image) => ({ id: image, status: "done" as const, error: null, own: true })), ...pictures];
  const { videos, add: addVideo, retry: retryVideo, remove: removeVideo } = useOwnVideos(ad?.videos ?? []);
  /** A film just sent: it takes its place once it is checked, unless the member chooses something else. */
  const [film, setFilm] = useState<string | null>(null);
  const checkedFilm = videos.find((v) => v.id === film && v.status === "ready" && v.coverId);
  if (checkedFilm?.coverId) {
    setFilm(null);
    setBoth((both) => ({ ...both, typed: { ...both.typed, media: { imageId: checkedFilm.coverId as string, videoId: checkedFilm.id } } }));
  }
  useEffect(() => {
    if (media?.videoId) later();
  }, [media?.videoId, later]);
  const draw = () => startOrdering(() => order("media", "picture", []));
  const [taking, startTaking] = useLongTask();
  const choose = (imageId: string, videoId: string | null = null) => {
    setFilm(null);
    set({ media: { imageId, videoId } });
  };
  const picked = known.find((p) => p.id === media?.imageId);
  const video = videos.find((v) => v.id === media?.videoId);
  const drawn = known.filter((p) => p.status === "done").map((p) => p.id);
  const imageSrc = media && (media.videoId || picked?.status === "done") ? `/api/generator/images/${media.imageId}` : undefined;

  // ---- Where it goes and what opens

  const page = pages.find((p) => p.id === typed.pageId);
  const site = goal === "traffic" || goal === "sales";
  const button = ctaOf(goal, typed.cta);
  const code = button === "send_message" ? CHAT_APPS[chatApp ?? "messenger"].cta : CTA_CODES[button];
  const formGone = goal === "leads" && page !== undefined && !page.formsError && typed.formId !== null && !page.forms.some((form) => form.id === typed.formId);
  const choosePage = (next: string) => {
    const chosen = pages.find((p) => p.id === next);
    if (!chosen) return;
    set(onPage(chosen, typed, goal));
  };
  const builder = `/campaigns/forms/new?${new URLSearchParams({ ...(page && { page: page.id }), back: oneAdLink(adset.id, draftId ?? undefined) })}`;

  // ---- Creating it

  const [tried, setTried] = useState(false);
  const [told, setTold] = useState<Missing>({});
  const [folded, setFolded] = useState({ more: false, tags: false, questions: false });
  const [createError, setCreateError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ shown: Summary; open: boolean } | null>(null);
  const [checking, startChecking] = useLongTask();
  const [creating, startCreating] = useLongTask();
  const [going, go] = useGo();
  const router = useRouter();
  const [made, setMade] = useState(false);
  const [createButton, setCreateButton] = useState<HTMLButtonElement | null>(null);
  const lacks: Missing = { ...missingOf(toKeep(typed), { goal, chatApp, account, pictures: known }), ...(formGone && { formId: "required" as const }), ...(film && { media: "not_ready" as const }) };
  const missing: Missing = tried ? { ...Object.fromEntries(Object.entries(told).filter(([key]) => same(typed[key as OneAdField], base[key as OneAdField]))), ...lacks } : {};
  const problem = (key: OneAdField) => {
    const why = missing[key];
    return why && t(`missing.${key}.${why}` as "missing.texts.required", { max: CHAT_LIMITS.question[account.source] });
  };
  const toFirst = (what: Missing) => {
    const [key, place] = PLACES.find(([field]) => what[field]) ?? [];
    if (!key || !place) return;
    setFolded((open) => ({ more: open.more || key === "pageId" || key === "instagramId", tags: open.tags || key === "urlTags", questions: open.questions || key === "questions" }));
    // Once its fold is open.
    setTimeout(() => {
      const field = document.getElementById(place);
      field?.focus();
      field?.scrollIntoView({ block: "center" });
    });
  };
  const toMade = (publish: string) => {
    drop();
    setMade(true);
    go(`${oneAdLink(adset.id)}?made=${publish}`, "replace");
  };
  const preview = async (again: string | null = null) => {
    const kept = await keep();
    if (!kept) return;
    const result = await runLong("previewOneAd", kept.id);
    if (!result.ok) {
      setSummary((s) => s && { ...s, open: false });
      if (result.publish) return toMade(result.publish);
      if (!result.missing) return setCreateError(errorText(result.error));
      setTold(result.missing);
      return toFirst(result.missing);
    }
    const changed = again !== null && summary ? changedIn(summary.shown.plan, result.plan) : [];
    setCreateError(changed.length ? t("create.changed", { fields: format.list(changed.map((key) => t(`fields.${key}`))) }) : again);
    setSummary({ shown: result, open: true });
    // What somebody else typed is in the ad, so it belongs on the page too.
    askNow();
  };
  const check = () => {
    setTried(true);
    setTold({});
    setCreateError(null);
    if (Object.keys(lacks).length) return toFirst(lacks);
    startChecking(() => preview());
  };
  const create = (acknowledged: number[]) =>
    startCreating(async () => {
      if (!summary || !id.current) return;
      setCreateError(null);
      const result = await runLong("createAd", id.current, summary.shown.key, acknowledged);
      if (result.ok) return toMade(result.id);
      if (result.publish) return toMade(result.publish);
      // What was shown is over, or lacks a note: it is shown anew, under a new key.
      if (result.error === "preview_expired" || result.error === "compliance_unconfirmed") return preview(errorText(result.error));
      setCreateError(errorText(result.error));
      // Without an answer it may be there: then the page goes to it.
      askNow();
    });
  // The ad was made, here without an answer or in another tab: its page takes over, unless a next one is being typed.
  const already = ad?.publish && ad.publish.state !== "failed" ? ad.publish.id : null;
  const typing = !sameFields(toKeep(typed), base);
  const elsewhere = typing || creating || made ? null : already;
  useEffect(() => {
    if (elsewhere) router.replace(`${oneAdLink(adset.id)}?made=${elsewhere}`);
  }, [elsewhere, adset.id, router]);
  const guard = useLeaveGuard((state === "failed" || state === "conflict") && !made);
  const [discarding, setDiscarding] = useState<string | null>(null);

  const failedRun = run?.state === "failed" && !busy;
  const questions = Array.from({ length: CHAT_LIMITS.questions }, (_, i) => typed.questions[i] ?? "");

  return (
    <div className="grid items-start gap-x-10 gap-y-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] [&_:is(a,button,input,summary,textarea)]:scroll-mb-20">
      <form
        noValidate
        aria-label={t("form")}
        className="grid min-w-0 grid-cols-1 gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!checking && !creating && !going) check();
        }}
      >
        <div inert={checking || made || opening || elsewhere !== null} className="@container grid gap-5">
          {start.draft && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-text-secondary">
              <p>
                {t("goesOn")}
                {start.draft.publish?.state === "failed" && (
                  <>
                    {" "}
                    <Link href={`${oneAdLink(adset.id)}?made=${start.draft.publish.id}`} className="text-foreground underline underline-offset-4">
                      {t("lastTry")}
                    </Link>
                  </>
                )}
              </p>
              <ConfirmRemove
                size="sm"
                label={t("over.label")}
                title={t("over.title")}
                body={t("over.body")}
                confirm={t("over.confirm")}
                onConfirm={async () => {
                  const result = id.current ? await change(() => runLong("discardOneAd", id.current as string)) : { ok: true as const };
                  if (!result.ok) return setDiscarding(errorText(result.error));
                  drop();
                  setMade(true);
                  onStartOver();
                }}
              />
            </div>
          )}
          <FormMessage error={discarding} />

          {blocks.texts ? (
            // One quiet line: whoever fills it alone lacks nothing.
            <p className="max-w-prose text-sm text-text-secondary">
              {blocks.texts.text}{" "}
              <Link href={blocks.texts.href} className="whitespace-nowrap text-foreground underline underline-offset-4">
                {tn("ai.setUp")}
              </Link>
            </p>
          ) : (
            <Panel aria-labelledby="one-ad-ai" title={<span id="one-ad-ai">{t("ai.title")}</span>} bodyClassName="grid gap-3">
              <Textarea id="one-ad-description" label={t("fields.description")} help={t("ai.help")} placeholder={tn("offer.placeholder")} rows={3} className="min-h-14 field-sizing-content" maxLength={2000} {...word("description")} />
              {start.lastDescription && !typed.description.trim() && (
                <Button type="button" variant="link" className="w-fit px-0" onClick={() => set({ description: start.lastDescription })}>
                  {t("ai.last")}
                </Button>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button ref={setPrepareButton} type="button" variant="secondary" pending={ordering && !busy} disabled={busy} aria-describedby="one-ad-price" onClick={prepare}>
                  {t(run ? "ai.again" : "ai.prepare")}
                </Button>
                <p id="one-ad-price" className="text-xs text-muted-foreground tabular-nums">
                  {t(priceOf([]) > (prices.texts ?? 0) ? "ai.price" : "ai.priceTexts", { cost: usd(priceOf([])) })}
                </p>
              </div>
              {blocks.pictures && <p className="text-xs text-muted-foreground">{t("ai.noPicture")}</p>}
              {orderError?.at === "all" && <FormMessage error={orderError.text} />}
              {failedRun && (
                <p role="alert" className="max-w-prose text-sm text-destructive">
                  {errorText(run.error ?? "generic")}
                </p>
              )}
              {busy && lost && <Unknown />}
              {busy && !lost && (
                <div className="grid gap-3">
                  <TideProgress
                    label={t(writing ? "ai.writing" : "ai.drawing")}
                    stages={[
                      { key: "texts", label: t("ai.stages.texts") },
                      { key: "picture", label: t("ai.stages.picture") },
                    ]}
                    current={writing ? "texts" : "picture"}
                    expect={t("ai.expect")}
                  />
                  {/* On the other side than the button that orders. */}
                  <Button type="button" variant="secondary" size="sm" className="justify-self-end" pending={stopping} onClick={stop}>
                    {tn("text.stop")}
                  </Button>
                </div>
              )}
            </Panel>
          )}

          <Panel
            aria-labelledby="one-ad-media"
            title={
              <span id="one-ad-media" tabIndex={-1} aria-describedby={problem("media") && "one-ad-media-error"} className="outline-none">
                {t("fields.media")}
              </span>
            }
            bodyClassName="grid gap-4"
          >
            {problem("media") && (
              <p id="one-ad-media-error" className="text-xs text-destructive">
                {problem("media")}
              </p>
            )}
            {picked && (picked.status === "refused" || picked.status === "failed") && (
              <p role="alert" className="text-sm text-destructive">
                {picked.status === "refused" ? tn("image.refused") : tn("image.failed", { reason: errorText(picked.error ?? "generic") })}
              </p>
            )}
            {(imageSrc || drawn.length > 0) && (
              <div className="flex flex-wrap items-center gap-4">
                {imageSrc && (
                  // The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={imageSrc} alt={t(media?.videoId ? "media.film" : "media.chosen")} className="size-24 bg-muted object-cover outline -outline-offset-1 outline-border" />
                )}
                <OtherVersion
                  what={t("fields.media")}
                  all={drawn}
                  current={media?.videoId ? "" : (media?.imageId ?? "")}
                  disabled={busy || ordering}
                  onPick={(imageId) => choose(imageId)}
                  more={null}
                />
              </div>
            )}
            {videos.length > 0 && (
              <fieldset className="min-w-0">
                <legend className="mb-2 text-sm font-medium">{t("media.films")}</legend>
                <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
                  {videos.map((v, n) => (
                    <VideoCell
                      key={v.id}
                      video={v}
                      name={tn("image.video", { n: videos.length - n })}
                      group="one-ad-film"
                      checked={media?.videoId === v.id}
                      onChoose={() => v.coverId && choose(v.coverId, v.id)}
                      onRetry={() => void retryVideo(v.id)}
                      onRemove={() => {
                        if (film === v.id) setFilm(null);
                        if (media?.videoId === v.id) set({ media: null });
                        void removeVideo(v.id);
                      }}
                    />
                  ))}
                </div>
              </fieldset>
            )}
            <div className="grid items-start gap-x-6 gap-y-4 @lg:grid-cols-2">
              <PhotoUpload
                place={async () => (await keep())?.place ?? null}
                onUploaded={(imageId) => {
                  setUploaded((all) => [imageId, ...all]);
                  choose(imageId);
                }}
              />
              <VideoUpload
                briefId={async () => (await keep())?.id ?? null}
                onUploaded={(uploadedId) => {
                  addVideo(uploadedId);
                  setFilm(uploadedId);
                }}
              />
            </div>
            {/* Always here, so nothing paid stands where something free was. */}
            {prices.picture !== null && (
              <div className="grid justify-items-start gap-1.5">
                <Button type="button" variant="secondary" pending={ordering && !busy} disabled={busy} aria-describedby="one-ad-picture-price" onClick={draw}>
                  {t(drawn.length ? "media.drawAnother" : "media.draw")}
                </Button>
                <p id="one-ad-picture-price" className="text-xs text-muted-foreground tabular-nums">
                  {t("media.drawHelp", { cost: usd(prices.picture) })}
                </p>
              </div>
            )}
            {orderError?.at === "media" && <FormMessage error={orderError.text} />}
            {start.others.length > 0 && (
              <Fold title={tn("image.others.title")} hint={format.number(start.others.length)}>
                <OtherPictures
                  others={start.others}
                  disabled={taking}
                  onTake={(adId) =>
                    startTaking(async () => {
                      setOrderError(null);
                      const kept = await keep();
                      if (!kept) return;
                      const result = await takeAdPictureAction(kept.id, adId);
                      if (!result.ok) return setOrderError({ at: "media", text: errorText(result.error) });
                      setUploaded((all) => [result.id, ...all]);
                      choose(result.id);
                    })
                  }
                />
              </Fold>
            )}
          </Panel>

          <Panel aria-labelledby="one-ad-words" title={<span id="one-ad-words">{t("words")}</span>} bodyClassName="grid gap-5">
            <div className="grid gap-2">
              <Textarea id="one-ad-text" label={t("fields.texts")} rows={6} className="field-sizing-content min-h-32" maxLength={3000} error={problem("texts")} aria-busy={coming("texts") || undefined} {...word("texts")} />
              {others("texts")}
            </div>
            <div className="grid gap-2">
              <Field id="one-ad-headline" label={t("fields.headlines")} help={tn("text.upTo", { max: LIMITS.headline })} autoComplete="off" maxLength={LIMITS.headline} error={problem("headlines")} {...word("headlines")} />
              {others("headlines")}
            </div>
            <div className="grid items-start gap-5 @xl:grid-cols-2">
              <Field id="one-ad-addition" label={t("fields.addition")} help={t("additionHelp", { max: LIMITS.description })} autoComplete="off" maxLength={LIMITS.description} {...word("addition")} />
              {GOAL_CTAS[goal].length > 1 && (
                <Control id="one-ad-button" label={t("fields.cta")}>
                  <Select id="one-ad-button" value={button} onValueChange={(cta) => set({ cta: cta as OneAdFields["cta"] })} options={GOAL_CTAS[goal].map((c) => ({ value: c, label: tg(`ctas.${c}`) }))} />
                </Control>
              )}
            </div>
          </Panel>

          {goal === "leads" && page && (
            <Panel aria-labelledby="one-ad-opens" title={<span id="one-ad-opens">{t("opens.leads")}</span>} bodyClassName="grid gap-4">
              {page.formsError ? (
                <p className="max-w-prose text-sm text-warning">{t("opens.formsUnread", { why: errorText(page.formsError) })}</p>
              ) : page.forms.length === 0 ? (
                <p className="max-w-prose text-sm text-warning">{t("opens.noForm", { page: page.name })}</p>
              ) : (
                <Control id="one-ad-form" label={t("fields.formId")}>
                  <div className="flex items-center gap-2">
                    <Select id="one-ad-form" invalid={Boolean(problem("formId"))} aria-describedby={problem("formId") && "one-ad-form-error"} value={typed.formId ?? ""} onValueChange={(formId) => set({ formId })} options={page.forms.map((form) => ({ value: form.id, label: form.name }))} />
                    {typed.formId && !formGone && <FormLook key={typed.formId} page={page} form={null} existing={page.forms.find((form) => form.id === typed.formId) ?? null} />}
                  </div>
                </Control>
              )}
              {problem("formId") && (
                <p id="one-ad-form-error" className="text-xs text-destructive">
                  {problem("formId")}
                </p>
              )}
              {newForm && !pages.some((p) => p.forms.some((form) => form.id === newForm)) && <p className="max-w-prose text-sm text-warning">{t("opens.notThereYet")}</p>}
              <Link id={page.forms.length ? undefined : "one-ad-form"} href={builder} className={page.forms.length ? "w-fit text-sm underline underline-offset-4" : buttonVariants({ variant: "secondary", className: "w-fit" })}>
                {t("opens.makeForm")}
              </Link>
            </Panel>
          )}

          {site && (
            <Panel aria-labelledby="one-ad-opens" title={<span id="one-ad-opens">{t("opens.site")}</span>} bodyClassName="grid gap-4">
              <Field id="one-ad-site" type="url" label={t("fields.websiteUrl")} autoComplete="url" placeholder="https://" maxLength={2000} error={problem("websiteUrl")} {...word("websiteUrl")} />
              <div id="one-ad-tags" tabIndex={-1} className="outline-none">
                <Fold title={t("tags.title")} hint={typed.urlTags.length ? t("tags.count", { count: typed.urlTags.length }) : t("tags.none")} open={folded.tags} onToggle={(tags) => setFolded((open) => ({ ...open, tags }))}>
                  <TagsField address={typed.websiteUrl.trim()} tags={typed.urlTags} error={problem("urlTags")} onChange={(urlTags) => set({ urlTags })} />
                </Fold>
              </div>
            </Panel>
          )}

          {goal === "messages" && (
            <Panel aria-labelledby="one-ad-opens" title={<span id="one-ad-opens">{t("opens.chat", { app: tn(`place.chat.apps.${chatApp ?? "messenger"}`) })}</span>} bodyClassName="grid gap-4">
              <Textarea id="one-ad-greeting" label={t("fields.greeting")} help={tn("place.chat.greetingHelp")} rows={2} className="min-h-14" maxLength={CHAT_LIMITS.greeting} error={problem("greeting")} {...word("greeting")} />
              <Fold title={t("fields.questions")} hint={format.number(questions.filter((q) => q.trim()).length)} open={folded.questions} onToggle={(open) => setFolded((all) => ({ ...all, questions: open }))}>
                <p className="text-xs text-muted-foreground">{tn("place.chat.questionsHelp", { max: CHAT_LIMITS.question[account.source] })}</p>
                {questions.map((q, i) => (
                  <Field key={i} id={`one-ad-question-${i}`} label={tn("place.chat.question", { n: i + 1 })} autoComplete="off" maxLength={CHAT_LIMITS.question[account.source]} value={q} onChange={(e) => set({ questions: questions.map((x, n) => (n === i ? e.target.value : x)) })} />
                ))}
                {problem("questions") && <p className="text-xs text-destructive">{problem("questions")}</p>}
              </Fold>
            </Panel>
          )}

          <div>
            <Fold title={t("more")} hint={page?.name} open={folded.more} onToggle={(more) => setFolded((open) => ({ ...open, more }))}>
              <Control id="one-ad-page" label={t("fields.pageId")} help={pages.length === 1 && start.joined?.pageId ? t("pageFixed") : undefined}>
                <Select id="one-ad-page" invalid={Boolean(problem("pageId"))} value={typed.pageId ?? ""} onValueChange={choosePage} options={pages.map((p) => ({ value: p.id, label: p.name }))} />
              </Control>
              {(problem("pageId") || problem("instagramId")) && <p className="text-xs text-destructive">{problem("pageId") ?? problem("instagramId")}</p>}
              {page?.instagram && (
                <label className="inline-flex w-fit cursor-pointer items-center gap-2 text-sm">
                  <Checkbox checked={typed.instagramId !== null} onChange={(e) => set({ instagramId: e.target.checked && page.instagram ? page.instagram.id : null })} />
                  {tn("place.more.instagram", { username: page.instagram.username })}
                </label>
              )}
              <Field id="one-ad-name" label={t("fields.name")} help={t("nameHelp")} autoComplete="off" maxLength={255} {...word("name")} />
            </Fold>
          </div>
          {start.from && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("from", { name: start.from.name })}</p>}
          {conflicts.length > 0 && (
            <Elsewhere onTheirs={() => settle(false)} onMine={() => settle(true)}>
              {t("changedElsewhere", { fields: format.list(conflicts.map((key) => t(`fields.${key}`))) })}
            </Elsewhere>
          )}
          <FormMessage error={saveError} />
        </div>

        <div className="grid gap-3">
          <TideProgress active={checking && !summary?.open} label={t("checking")} />
          {tried && Object.keys(missing).length > 0 && <FormMessage error={t("incomplete", { count: Object.keys(missing).length })} />}
          {!summary?.open && <FormMessage error={createError} />}
        </div>
        <StepBar>
          <span className="flex min-w-0 items-center gap-3 sm:gap-4">
            <SaveNote state={state} />
            <a href="#one-ad-look" className={buttonVariants({ variant: "ghost", size: "lg", className: "@2xl/main:hidden" })}>
              {t("toPreview")}
            </a>
            <Button ref={setCreateButton} type="submit" size="lg" pending={checking || going} disabled={writing || Boolean(run?.pictureNext)}>
              {t("create.open")}
            </Button>
          </span>
        </StepBar>
      </form>

      {/* Beside the form on a wide page the preview stays in view; on a phone it comes after it. */}
      <section id="one-ad-look" tabIndex={-1} aria-labelledby="one-ad-look-title" className="grid min-w-0 scroll-mt-16 gap-3 outline-none @2xl/main:sticky @2xl/main:top-16 @2xl/main:max-h-[calc(100dvh-5rem)] @2xl/main:overflow-y-auto @2xl/main:overscroll-contain @2xl/main:px-1 lg:@2xl/main:top-8 lg:@2xl/main:max-h-[calc(100dvh-4rem)]">
        <h2 id="one-ad-look-title" className="text-base font-medium">
          {t("preview")}
        </h2>
        <AdPreview
          adId={adset.id}
          name={shown("headlines") || t("title")}
          advertiser={page?.name ?? account.name}
          creative={{ format: media?.videoId ? "video" : "image", title: shown("headlines") || null, body: shown("texts") || null, description: shown("addition") || null, cta: code, linkUrl: site && isHttpsUrl(typed.websiteUrl.trim()) ? typed.websiteUrl.trim() : null, pageId: null, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] }}
          media={[]}
          hasThumbnail={false}
          imageSrc={imageSrc}
          videoSrc={video ? `/api/generator/videos/${video.id}` : undefined}
        />
      </section>

      {asking.run > 0 && (
        <OverwriteDialog
          key={asking.run}
          fields={asking.fields}
          priceOf={priceOf}
          open={asking.open}
          onClose={() => setAsking((a) => ({ ...a, open: false }))}
          onConfirm={(over) => {
            setAsking((a) => ({ ...a, open: false }));
            startOrdering(() => order("all", "all", over));
          }}
          opener={prepareButton}
        />
      )}
      {summary && <CreateDialog summary={summary.shown} open={summary.open} creating={creating || going || checking} error={createError} onCreate={create} onClose={() => (setSummary({ ...summary, open: false }), setCreateError(null))} opener={createButton} />}
      {guard}
    </div>
  );
}
