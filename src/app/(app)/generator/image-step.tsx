"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { AdImage } from "@/components/ad-parts";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useOwnVideos, VideoCell, VideoUpload } from "@/components/own-videos";
import { PhotoUpload } from "@/components/photo-upload";
import { Control } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { Button } from "@/components/ui/button";
import { Radio } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { ProgressWave } from "@/components/wave-mark";
import { FORMATS, type Format, IMAGE_MODELS, type OwnVideo, UPLOAD } from "@/lib/ad-generator/constants";
import type { BriefImage } from "@/lib/ad-generator/service";
import { chosenAtOrder, type Flow } from "@/lib/ad-generator/steps";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useSendingKey } from "@/lib/use-sending-key";
import { choosePictureAction, chooseVideoAction, takeAdPictureAction } from "./actions";
import { unanswered } from "./live";
import { type AiBlock, AiNotice, Fold, StepBar, useGo } from "./parts";

// Product names, the same in every language.
const MODEL_NAMES: Record<string, string> = {
  "google:gemini-nano-banana@3": "Nano Banana 3",
  "bytedance:seedream@5.5": "Seedream 5.5",
  "bfl:flux@3.1-image": "FLUX 3.1",
  "alibaba:qwen-image@3.0-pro": "Qwen-Image 3.0 Pro",
};
const RATIOS: Record<Format, string> = { square: "1:1", portrait: "4:5", story: "9:16" };

type Props = {
  id: string;
  pick: NonNullable<Flow["pick"]>;
  /** What a generated picture would show, and the words on it. */
  idea: { concept: string; onImageText: string };
  /** The ad's pictures, those of the picked text first. */
  images: BriefImage[];
  imageId: string | null;
  /** The ad's own videos, the newest first. */
  videos: OwnVideo[];
  videoId: string | null;
  /** The team's best ads whose picture can be taken. */
  others: { id: string; name: string }[];
  blocked: AiBlock;
};

/** Step 3: one picture, generated on demand, the member's own, or one of an ad that already does well; or the member's own video. */
export function ImageStep({ id, pick, idea, images, imageId, videos: stored, videoId, others, blocked }: Props) {
  const t = useTranslations("newAd.image");
  const errorText = useErrorText("newAd");
  const format = useFormatter();
  const router = useRouter();
  const { videos, add, retry, remove } = useOwnVideos(stored);
  // A picture made for this very text is the likely one, else the last film. The id of a picture or of a video.
  const [chosen, setChosen] = useState(videoId ?? imageId ?? images.find((i) => i.status === "done" && i.versionId === pick.versionId && i.adIndex === pick.adIndex)?.id ?? stored.find((v) => v.status === "ready")?.id ?? null);
  /** Pictures just ordered: finished, they take the place of the one chosen before, until the member chooses again. */
  const [ordered, setOrdered] = useState<string[]>([]);
  const picks = useRef(0);
  const [model, setModel] = useState<string>(IMAGE_MODELS[0].id);
  const [shape, setShape] = useState<Format>("square");
  const [count, setCount] = useState(1);
  const [concept, setConcept] = useState(idea.concept);
  const [words, setWords] = useState(idea.onImageText);
  const [error, setError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, { status: BriefImage["status"]; error: string | null }>>({});
  const [ordering, startOrdering] = useLongTask();
  const sending = useSendingKey();
  const [taking, startTaking] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [going, go] = useGo();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const price = (IMAGE_MODELS.find((m) => m.id === model)?.priceUsd ?? 0) * count;
  const shown = images.map((img) => ({ ...img, ...live[img.id] }));
  const waiting = shown.filter((img) => img.status === "pending").map((img) => img.id);
  const waitingKey = waiting.join(",");
  // The batch: pictures seen pending, kept after they settle, so that the water has a real share of them; a new batch
  // starts when pictures turn up after the last one settled (state adjusted during render, as React documents).
  const [batch, setBatch] = useState<string[]>([]);
  const fresh = waiting.filter((imageId) => !batch.includes(imageId));
  const open = batch.some((imageId) => waiting.includes(imageId));
  if (fresh.length) setBatch(open ? [...batch, ...fresh] : fresh);
  const settled = shown.filter((img) => batch.includes(img.id) && img.status !== "pending").length;
  // Until the member chooses, the newest finished picture is the one; one that is gone counts as none.
  const done = shown.filter((img) => img.status === "done");
  const made = done.find((img) => ordered.includes(img.id))?.id;
  const video = made ? undefined : videos.find((v) => v.id === chosen && v.status === "ready")?.id;
  const current = made ?? video ?? done.find((img) => img.id === chosen)?.id ?? done.find((img) => batch.includes(img.id))?.id ?? null;

  useEffect(() => {
    if (!waitingKey) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // One round at a time: the next starts 3 s after the previous answered (a status call may download the image).
    const poll = async () => {
      const answers = await Promise.all(
        waitingKey.split(",").map(async (imageId) => {
          const response = await fetch(`/api/generator/images/${imageId}/status`).catch(() => null);
          const body = response?.ok ? ((await response.json().catch(() => null)) as { status: BriefImage["status"]; error: string | null } | null) : null;
          return [imageId, body] as const;
        }),
      );
      if (stopped) return;
      const news: typeof live = {};
      for (const [imageId, body] of answers) if (body && body.status !== "pending") news[imageId] = body;
      if (Object.keys(news).length) setLive((prev) => ({ ...prev, ...news }));
      else timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waitingKey]);

  const order = () =>
    startOrdering(async () => {
      setOrderError(null);
      // The one on the screen stays until the new ones are there, or for good when the member chooses meanwhile.
      setChosen(chosenAtOrder(chosen, current, videos));
      setOrdered([]);
      const before = picks.current;
      const wanted = { modelId: model, format: shape, count, concept, onImageText: words };
      const what = JSON.stringify(wanted);
      const result = await runLong("orderPictures", id, { ...wanted, key: sending.take(what) });
      if (!result.ok) {
        // Without an answer it may have gone through, and then it is found by its key.
        if (!unanswered(result) && result.error !== "pictures_sending") sending.drop();
        // Those ordered before may be there by now.
        if (result.error === "pictures_sending") router.refresh();
        return setOrderError(errorText(result.error));
      }
      sending.done(what);
      if (picks.current === before) setOrdered(result.imageIds);
      router.refresh();
    });
  const next = () =>
    startSaving(async () => {
      // Chosen as it was sent, and still being checked: another one would go on in its place.
      if (!made && videos.some((v) => v.id === chosen && v.status === "checking")) return setError(errorText("video_checking"));
      if (!current) return setError(t("needed"));
      setError(null);
      const result = await (video ? chooseVideoAction : choosePictureAction)(id, current);
      if (!result.ok) return setError(errorText(result.error));
      go(`/generator/${id}?step=place`);
    });
  /** Also a click on the one that is marked already, which is no change for the browser: the member wants to keep it. */
  const choose = (what: string) => {
    picks.current += 1;
    setChosen(what);
    setOrdered([]);
  };
  const added = (imageId: string) => {
    choose(imageId);
    setError(null);
    router.refresh();
  };

  return (
    <form
      aria-label={t("form")}
      className="grid grid-cols-1 grid-rows-[minmax(0,1fr)_auto] gap-8"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saving && !going) next();
      }}
    >
      <div className="grid content-start gap-6">
        {open && <TideProgress label={t("progress", { count: batch.length })} value={settled} of={batch.length} expect={t("expect")} />}
        {shown.length + videos.length > 0 && (
          <fieldset className="min-w-0">
            <legend className="sr-only">{t("legend")}</legend>
            <div className="grid grid-cols-2 gap-3 @xl/main:grid-cols-3 @3xl/main:grid-cols-4">
              {videos.map((v, n) => (
                <VideoCell
                  key={v.id}
                  video={v}
                  name={t("video", { n: videos.length - n })}
                  group="ad-image"
                  checked={current === v.id}
                  onChoose={() => {
                    choose(v.id);
                    setError(null);
                  }}
                  onRetry={() => void retry(v.id)}
                  onRemove={() => void remove(v.id)}
                />
              ))}
              {shown.map((img, n) => {
                const own = img.format === UPLOAD;
                const name = t(own ? "own" : "generated", { n: shown.length - n });
                if (img.status !== "done")
                  return (
                    <div key={img.id} className="grid aspect-square place-content-center justify-items-center gap-2 bg-muted p-3 text-center text-xs text-text-secondary">
                      {img.status === "pending" ? (
                        <>
                          <ProgressWave />
                          {t("pending")}
                        </>
                      ) : (
                        <span className="text-destructive">{img.status === "refused" ? t("refused") : t("failed", { reason: errorText(img.error ?? "generic") })}</span>
                      )}
                    </div>
                  );
                return (
                  <div key={img.id} className="grid content-start gap-1">
                    <label className="grid cursor-pointer content-start gap-1.5 p-1.5 text-xs transition-colors duration-150 has-[:checked]:bg-foreground has-[:checked]:text-background [&:not(:has(:checked))]:hover:bg-accent">
                      {/* The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/api/generator/images/${img.id}`} alt="" loading="lazy" className="aspect-square w-full bg-muted object-contain outline -outline-offset-1 outline-border" />
                      <span className="flex min-h-6 items-center gap-1.5">
                        <Radio name="ad-image" checked={current === img.id} onChange={() => choose(img.id)} onClick={() => choose(img.id)} />
                        <span className="min-w-0 truncate">{name}</span>
                      </span>
                    </label>
                    {/* The address has no name of its own for the file: the browser makes one from its type. */}
                    <a href={`/api/generator/images/${img.id}`} download className="w-fit px-1.5 py-1 text-xs text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                      {t("download")}
                      <span className="sr-only">: {name}</span>
                    </a>
                  </div>
                );
              })}
            </div>
          </fieldset>
        )}

        <div className={cn("grid items-start gap-x-10 gap-y-6 @2xl/main:grid-cols-2", (ordering || taking) && "opacity-60")} inert={ordering || taking}>
          <section aria-labelledby="ad-generate" className="grid justify-items-start gap-2">
            <h2 id="ad-generate" className="text-sm font-medium">
              {t("generateTitle")}
            </h2>
            {blocked ? (
              <AiNotice blocked={blocked} />
            ) : (
              <>
                <Button type="button" variant="secondary" pending={ordering} disabled={!concept.trim()} aria-describedby="ad-price" onClick={order}>
                  {t("generate", { count })}
                </Button>
                <p id="ad-price" className="text-xs text-muted-foreground tabular-nums">
                  {t("price", { cost: usd(price) })}
                </p>
              </>
            )}
            <FormMessage error={orderError} />
          </section>
          <section aria-labelledby="ad-photo" className="grid justify-items-start gap-2">
            <h2 id="ad-photo" className="text-sm font-medium">
              {t("photoTitle")}
            </h2>
            <PhotoUpload place={pick} onUploaded={added} />
            <VideoUpload
              briefId={id}
              onUploaded={(uploaded) => {
                add(uploaded);
                choose(uploaded);
                setError(null);
              }}
            />
          </section>
        </div>

        <div>
          {!blocked && (
            <Fold title={t("options")}>
              <Textarea id="ad-concept" label={t("concept")} help={t("conceptHelp")} rows={3} maxLength={1200} value={concept} onChange={(e) => setConcept(e.target.value)} />
              <Field id="ad-words" label={t("words")} help={t("wordsHelp")} maxLength={120} autoComplete="off" value={words} onChange={(e) => setWords(e.target.value)} />
              <div className="grid items-start gap-5 @xl/main:grid-cols-[minmax(0,1fr)_7rem_6rem]">
                <Control id="ad-model" label={t("model")}>
                  <Select id="ad-model" value={model} onValueChange={setModel} options={IMAGE_MODELS.map((m) => ({ value: m.id, label: MODEL_NAMES[m.id] ?? m.id, hint: t("each", { price: usd(m.priceUsd) }) }))} />
                </Control>
                <Control id="ad-shape" label={t("shape")}>
                  <Select id="ad-shape" value={shape} onValueChange={(v) => setShape(v as Format)} options={(Object.keys(FORMATS) as Format[]).map((f) => ({ value: f, label: RATIOS[f] }))} />
                </Control>
                <Control id="ad-count" label={t("count")}>
                  <Select id="ad-count" value={String(count)} onValueChange={(v) => setCount(Number(v))} options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: format.number(n) }))} />
                </Control>
              </div>
            </Fold>
          )}
          {others.length > 0 && (
            <Fold title={t("others.title")} hint={format.number(others.length)}>
              <p className="max-w-prose text-sm text-text-secondary">{t("others.intro")}</p>
              <ul className="grid grid-cols-2 gap-3 @xl/main:grid-cols-3 @3xl/main:grid-cols-6">
                {others.map((ad) => (
                  <li key={ad.id} className="grid content-start gap-1.5 text-xs">
                    <AdImage adId={ad.id} image="media" alt="" className="aspect-square h-auto w-full" />
                    <span className="truncate">{ad.name}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="w-fit"
                      disabled={taking}
                      onClick={() =>
                        startTaking(async () => {
                          setOrderError(null);
                          const result = await takeAdPictureAction(id, ad.id);
                          if (!result.ok) return setOrderError(errorText(result.error));
                          added(result.id);
                        })
                      }
                    >
                      {t("others.use")}
                      <span className="sr-only">: {ad.name}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </Fold>
          )}
        </div>
        <FormMessage error={error} />
      </div>
      <StepBar back={`/generator/${id}?step=text`}>
        <Button type="submit" size="lg" pending={saving || going}>
          {t("next")}
        </Button>
      </StepBar>
    </form>
  );
}
