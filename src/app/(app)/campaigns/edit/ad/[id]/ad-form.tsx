"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AdPreview } from "@/components/ad-preview";
import { clock } from "@/components/audio-player";
import { Field } from "@/components/field";
import { useLeaveGuard } from "@/components/leave-guard";
import { useOwnVideos, VideoCell, VideoUpload } from "@/components/own-videos";
import { Panel } from "@/components/panel";
import { PhotoUpload } from "@/components/photo-upload";
import { Control, ImageChoice } from "@/components/picture-choice";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { type AdValues, buttonsFor, MAX_CONTENT } from "@/lib/ad-content";
// Types only: the server module stays out of the browser bundle.
import type { AdEditForm } from "@/lib/ad-content-edit";
import type { EditChange } from "@/lib/ad-edit-text";
import { buttonText, changeLines } from "@/lib/ad-edit-words";
import type { AdCreative } from "@/lib/ad-preview";
import { isHttpsUrl } from "@/lib/lead-form";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { Refusal, type Refused } from "../../../refusal";
import { unanswered } from "../../../use-preview";
import { ReviewDialog } from "../../review-dialog";

type Review = { key: string; name: string; changes: EditChange[]; content: boolean; enhancements: boolean };

const NOTHING: AdCreative = { format: "unknown", title: null, body: null, description: null, cta: null, linkUrl: null, pageId: null, leadFormId: null, cards: [], videoId: null, bodies: [], titles: [] };
// shortcut: the browser keeps an ad's images for a day under the same address, so only this member's are fetched anew;
// a teammate's lists show the old picture for up to a day (the ad's page at once). Version the lists' addresses if that matters.
const freshImages = (id: string) => Promise.allSettled(["media/0", "media/0?small", "thumbnail"].map((image) => fetch(`/api/ads/${id}/${image}`, { cache: "reload" })));

/** What one ad shows as a form, with the ad beside it as it will look; "Review changes" lists what differs from Meta, and only that is saved. */
export function AdForm({ form, back }: { form: AdEditForm; back: string }) {
  const { id, shape, look } = form;
  const { values: initial, can, kind, fixed } = shape;
  const t = useTranslations("adContent");
  const edit = useTranslations("adEdit");
  const words = useTranslations("changes");
  const common = useTranslations("common");
  const errorText = useErrorText("adActions");
  const format = useFormatter();
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const submit = useRef<HTMLButtonElement>(null);

  const [name, setName] = useState(form.name);
  const [values, setValues] = useState({ text: initial.text ?? "", headline: initial.headline ?? "", description: initial.description ?? "", link: initial.link ?? "" });
  const [button, setButton] = useState(initial.button);
  const [formId, setFormId] = useState(initial.form);
  const [pictures, setPictures] = useState(form.pictures);
  const [picture, setPicture] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const { videos, add: addVideo, retry: retryVideo, remove: removeVideo } = useOwnVideos(form.videos);
  const [video, setVideo] = useState<string | null>(null);
  const [pickingVideo, setPickingVideo] = useState(false);
  const ownVideo = videos.find((v) => v.id === video && v.status === "ready");
  // The picture of a video ad is what people see before it plays.
  const isVideo = kind === "video" || video !== null;

  const [review, setReview] = useState<Review | null>(null);
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [checking, startChecking] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [done, setDone] = useState(false);
  const typed = JSON.stringify([name, values, button, formId, picture, video]);
  const [first] = useState(typed);
  const guard = useLeaveGuard(typed !== first && !done);

  const set = (change: Partial<typeof values>) => setValues((v) => ({ ...v, ...change }));
  const link = values.link.trim();

  const check = async (told: Refused | null = null) => {
    if (!name.trim()) return setRefused({ error: "name_invalid" });
    if (can.link && link !== initial.link && !isHttpsUrl(link)) return setRefused({ error: "link_invalid" });
    if (video && !ownVideo) return setRefused({ error: "video_checking" });
    setRefused(null);
    const asked: AdValues = { name: name.trim(), text: values.text || null, headline: values.headline || null, description: values.description || null, button, link: link || null, form: formId, picture, video };
    const result = await runLong("previewAdEdit", id, asked);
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
      const result = await runLong("applyAdEdit", { key: review.key, id });
      if (result.ok) {
        setDone(true);
        if (review.content) await freshImages(id);
        toast({ title: edit("saved", { name: name.trim() }) });
        router.push(back);
        return;
      }
      // The ad moved or the review ran out: the dialog lists the changes against what is there now.
      if (result.error === "changed_meanwhile" || result.error === "preview_expired") return check(result);
      setRefused(result);
      // The key was used up: back to the form, with everything still typed in. While Meta works on the video it was not:
      // the same button goes on.
      if (!unanswered(result.error) && result.error !== "video_processing") setOpen(false);
    });

  const wrong = (...codes: string[]) => (refused && !open && codes.includes(refused.error) ? errorText(refused.error) : undefined);
  const stored = look.version ? `?v=${new Date(look.version).getTime()}` : "";
  const present = look.media.includes(0) ? `/api/ads/${id}/media/0${stored}` : look.hasThumbnail ? `/api/ads/${id}/thumbnail` : null;
  const thumb = (src: string | null, alt: string) =>
    src ? (
      // The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
      // eslint-disable-next-line @next/next/no-img-element
      <img src={src} alt={alt} className="aspect-square w-full max-w-48 rounded-xs bg-muted object-contain outline -outline-offset-1 outline-border" />
    ) : (
      alt
    );
  const lines = review
    ? changeLines({ t: words, format, locale }, review.changes, "").map((line, i) => {
        const change = review.changes[i];
        if (change.field === "video") return { ...line, after: ownVideo ? `${line.after} (${clock((ownVideo.durationMs ?? 0) / 1000)})` : line.after };
        return change.field === "picture" || change.field === "cover" ? { ...line, before: thumb(present, line.before), after: thumb(`/api/generator/images/${change.after}`, line.after) } : line;
      })
    : [];

  const base = look.creative ?? NOTHING;
  const shown: AdCreative =
    kind === null
      ? base
      : kind === "carousel"
        ? { ...base, body: values.text || null }
        : { ...base, ...(ownVideo && { format: "video" }), body: values.text || null, title: values.headline || null, description: values.description || null, cta: button, linkUrl: can.link ? (isHttpsUrl(link) ? link : null) : base.linkUrl };

  return (
    <div className="grid items-start gap-x-10 gap-y-10 @2xl/main:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @5xl/main:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <form
        noValidate
        aria-label={t("title")}
        className="grid min-w-0 gap-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!checking) startChecking(() => check());
        }}
      >
        {/* What is being checked stays as it is until the review answers. */}
        <div inert={checking} className="@container grid gap-5">
          <Panel aria-label={t("name")} bodyClassName="grid gap-3 pt-4">
            <Field id="ad-name" label={t("name")} help={t("nameHelp")} autoComplete="off" maxLength={255} required value={name} error={wrong("name_invalid")} onChange={(e) => setName(e.target.value)} />
            {fixed && <p className="max-w-prose text-sm text-text-secondary">{t(`fixed.${fixed}`)}</p>}
          </Panel>

          {can.text && (
            <Panel aria-labelledby="ad-content-title" title={<span id="ad-content-title">{t("content")}</span>} bodyClassName="grid gap-5">
              <Textarea id="ad-text" label={words("edit.fields.text")} rows={7} maxLength={MAX_CONTENT.text} value={values.text} error={wrong("text_required")} onChange={(e) => set({ text: e.target.value })} />
              {(can.headline || can.description) && (
                <div className="grid items-start gap-5 @xl:grid-cols-2">
                  {can.headline && <Field id="ad-headline" label={words("edit.fields.headline")} maxLength={MAX_CONTENT.headline} value={values.headline} error={wrong("headline_required")} onChange={(e) => set({ headline: e.target.value })} />}
                  {can.description && <Field id="ad-description" label={words("edit.fields.description")} help={t("descriptionHelp")} maxLength={MAX_CONTENT.description} value={values.description} onChange={(e) => set({ description: e.target.value })} />}
                </div>
              )}
              {(can.button || can.link || can.form) && (
                <div className="grid items-start gap-5 @xl:grid-cols-2">
                  {can.button && (
                    <Control id="ad-button" label={words("edit.fields.button")}>
                      <Select
                        id="ad-button"
                        value={button ?? ""}
                        onValueChange={(v) => setButton(v || null)}
                        options={[...(initial.button ? [] : [{ value: "", label: buttonText(words, null) }]), ...buttonsFor(shape).map((code) => ({ value: code, label: buttonText(words, code) }))]}
                      />
                    </Control>
                  )}
                  {can.link && <Field id="ad-link" type="url" label={words("edit.fields.link")} autoComplete="off" maxLength={2000} value={values.link} error={wrong("link_invalid")} onChange={(e) => set({ link: e.target.value })} />}
                  {can.form &&
                    (form.forms ? (
                      <Control id="ad-lead-form" label={words("edit.fields.form")} help={t("formHelp")}>
                        <Select id="ad-lead-form" aria-describedby="ad-lead-form-help" value={formId ?? ""} onValueChange={setFormId} options={form.forms.map((f) => ({ value: f.id, label: f.name }))} />
                      </Control>
                    ) : (
                      <p className="text-sm text-warning">{t("formsUnread")}</p>
                    ))}
                </div>
              )}
              {wrong("form_gone") && <p className="text-xs text-destructive">{wrong("form_gone")}</p>}
              {kind === "carousel" && <p className="max-w-prose text-xs text-muted-foreground">{t("only.carousel")}</p>}
            </Panel>
          )}

          {(can.video || kind === "image") && (
            <Panel aria-labelledby="ad-video-title" title={<span id="ad-video-title">{words("edit.fields.video")}</span>} bodyClassName="grid justify-items-start gap-4">
              {can.video ? (
                <>
                  <Button type="button" variant="secondary" aria-expanded={pickingVideo} aria-controls="ad-videos" onClick={() => setPickingVideo(!pickingVideo)}>
                    {t(kind === "video" ? "video.change" : "video.insert")}
                  </Button>
                  {kind === "video" && <p className="max-w-prose text-xs text-muted-foreground">{t("video.noPicture")}</p>}
                  <div id="ad-videos" hidden={!pickingVideo} className="grid w-full gap-4">
                    {videos.length > 0 && (
                      <fieldset className="min-w-0">
                        <legend className="mb-2 text-sm font-medium">{t("video.legend")}</legend>
                        <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
                          {videos.map((v, n) => (
                            <VideoCell key={v.id} video={v} name={t("video.option", { n: n + 1 })} group="ad-video" checked={video === v.id} onChoose={() => setVideo(v.id)} onRetry={() => void retryVideo(v.id)} onRemove={() => void removeVideo(v.id)} />
                          ))}
                        </div>
                      </fieldset>
                    )}
                    <VideoUpload
                      onUploaded={(uploaded) => {
                        addVideo(uploaded);
                        setVideo(uploaded);
                      }}
                    />
                    {form.source === "zernio" && <p className="max-w-prose text-xs text-muted-foreground">{t("video.zernioCover")}</p>}
                    {video && (
                      <Button type="button" variant="ghost" className="w-fit" onClick={() => setVideo(null)}>
                        {t(kind === "video" ? "video.keep" : "video.keepPicture")}
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <p className="max-w-prose text-sm text-text-secondary">{t("video.newAd")}</p>
              )}
            </Panel>
          )}

          {can.picture && (
            <Panel aria-labelledby="ad-picture-title" title={<span id="ad-picture-title">{words(`edit.fields.${isVideo ? "cover" : "picture"}`)}</span>} bodyClassName="grid justify-items-start gap-4">
              {isVideo && <p className="max-w-prose text-xs text-muted-foreground">{t("picture.coverHelp")}</p>}
              <Button type="button" variant="secondary" aria-expanded={picking} aria-controls="ad-pictures" onClick={() => setPicking(!picking)}>
                {t(isVideo ? "picture.changeCover" : "picture.change")}
              </Button>
              <div id="ad-pictures" hidden={!picking} className="grid gap-4">
                {pictures.length > 0 && <ImageChoice name="ad-picture" legend={t("picture.legend")} images={pictures} value={picture ?? ""} onChange={setPicture} optionLabel={(n) => t("picture.option", { n })} />}
                <PhotoUpload
                  onUploaded={(uploaded) => {
                    setPictures((list) => [{ id: uploaded }, ...list]);
                    setPicture(uploaded);
                  }}
                />
                {picture && (
                  <Button type="button" variant="ghost" className="w-fit" onClick={() => setPicture(null)}>
                    {t("picture.keep")}
                  </Button>
                )}
              </div>
            </Panel>
          )}
        </div>

        <div className="grid gap-3">
          <TideProgress active={checking} label={edit("review.checking")} expect={edit("review.checkingExpect")} />
          {!open && <Refusal refused={refused} />}
          <div className="flex flex-wrap gap-2">
            <Button ref={submit} type="submit" pending={checking}>
              {edit("review.open")}
            </Button>
            <Link href={back} className={buttonVariants({ variant: "ghost" })}>
              {common("cancel")}
            </Link>
          </div>
        </div>
      </form>

      {/* Beside the form on a wide page the preview stays in view; on a phone it comes after it. */}
      <section aria-labelledby="ad-look-title" className="grid min-w-0 gap-3 @2xl/main:sticky @2xl/main:top-16 @2xl/main:max-h-[calc(100dvh-5rem)] @2xl/main:overflow-y-auto @2xl/main:overscroll-contain @2xl/main:px-1 lg:@2xl/main:top-8 lg:@2xl/main:max-h-[calc(100dvh-4rem)]">
        <h2 id="ad-look-title" className="text-base font-medium">
          {t("preview")}
        </h2>
        <AdPreview
          adId={id}
          name={name}
          advertiser={form.account.name}
          creative={shown}
          media={look.media}
          hasThumbnail={look.hasThumbnail}
          version={look.version && new Date(look.version)}
          imageSrc={picture || ownVideo ? `/api/generator/images/${picture ?? ownVideo?.coverId}` : undefined}
          videoSrc={ownVideo && `/api/generator/videos/${ownVideo.id}`}
        />
      </section>

      <ReviewDialog
        open={open}
        name={review?.name ?? name}
        lines={lines}
        warnings={review?.content ? [t("reviewedAgain"), edit("review.learning"), ...(review.enhancements ? [t("enhancements")] : [])] : []}
        saving={saving}
        refused={refused}
        onSave={save}
        onClose={() => {
          setOpen(false);
          setRefused(null);
        }}
        opener={submit}
      />
      {guard}
    </div>
  );
}
