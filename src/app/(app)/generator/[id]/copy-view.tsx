"use client";

import { Copy } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "cn";
import { FormMessage } from "@/components/form-message";
import { Panel } from "@/components/panel";
import { PhotoUpload } from "@/components/photo-upload";
import { type TideStage, TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { ProgressWave } from "@/components/wave-mark";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { controlClass } from "@/components/ui/control";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useErrorText } from "@/lib/error-text";
import { FORMATS, type Format, IMAGE_MODELS, UPLOAD } from "@/lib/ad-generator/constants";
import { cut, type Flag, LIMITS } from "@/lib/ad-generator/enforce";
import { type CopyPackage, CTAS } from "@/lib/ad-generator/schema";
import type { BriefImage } from "@/lib/ad-generator/service";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { saveEditedCopyAction } from "../actions";

type Ad = CopyPackage["ads"][number];

// Product names, the same in every language.
const MODEL_NAMES: Record<string, string> = {
  "google:gemini-nano-banana@3": "Nano Banana 3",
  "bytedance:seedream@5.5": "Seedream 5.5",
  "bfl:flux@3.1-image": "FLUX 3.1",
  "alibaba:qwen-image@3.0-pro": "Qwen-Image 3.0 Pro",
};
const RATIOS: Record<Format, string> = { square: "1:1", portrait: "4:5", story: "9:16" };
const SEVERITY = { info: "info", warning: "warning", block: "danger" } as const;
const subhead = "text-xs text-muted-foreground";

/** The generator's road, as the member walks it: texts, then images, then publishing (owner #48: stages of the real flow). */
export function useGeneratorStages(): TideStage[] {
  const t = useTranslations("generator.progress.stages");
  return [
    { key: "copy", label: t("copy") },
    { key: "images", label: t("images") },
    { key: "publish", label: t("publish") },
  ];
}

/** Icon-only copy action: the tooltip says what it copies, as the accessible name does. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useTranslations("generator");
  const toast = useToast();
  const name = t("copyField", { field: label });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={name}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              toast({ title: t("copied", { field: label }) });
            } catch {
              toast({ title: t("copyFailed"), variant: "error" });
            }
          }}
        >
          <Copy aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
}

/** One editable text with its copy button; `max` adds a live counter that marks the field past the limit. */
function EditText({ id, label, value, onChange, max, rows, hint }: { id: string; label: string; value: string; onChange: (value: string) => void; max?: number; rows?: number; hint?: string }) {
  const t = useTranslations("generator");
  const over = max !== undefined && value.length > max;
  const describedBy = [max !== undefined && `${id}-count`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid gap-1.5">
      {/* The copy button sits on the label's line and keeps it 32 px tall, so labels in a row stay aligned. */}
      <div className="flex min-h-7 items-end justify-between gap-2">
        <Label htmlFor={id} className="pb-1">
          {label}
        </Label>
        <CopyButton value={value} label={label} />
      </div>
      {rows ? (
        <textarea
          id={id}
          rows={rows}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-describedby={describedBy}
          aria-invalid={over || undefined}
          className={cn(controlClass, "min-h-20 resize-y px-2.5 py-1.5 leading-5")}
        />
      ) : (
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy} aria-invalid={over || undefined} />
      )}
      {(max !== undefined || hint) && (
        <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          {hint && <span id={`${id}-hint`}>{hint}</span>}
          {max !== undefined && (
            <span id={`${id}-count`} className={cn("ml-auto tabular-nums", over && "text-destructive")}>
              {over ? t("counterOver", { count: value.length, max }) : t("counter", { count: value.length, max })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Read-only text with a copy button (hooks, analysis, form questions). */
function TextItem({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="grid min-w-0 gap-0.5">
        <span className={subhead}>{label}</span>
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>
        {children}
      </div>
      {value && <CopyButton value={value} label={label} />}
    </div>
  );
}

/** Short facts under a text (hook type, bucket; question kind), set apart by space, never chained. */
function Facts({ items }: { items: ReactNode[] }) {
  return <span className="flex flex-wrap gap-x-4 gap-y-0.5 pt-0.5 text-xs text-text-secondary">{items.filter(Boolean).map((item, i) => <span key={i}>{item}</span>)}</span>;
}

/** The shown version: analysis, hooks, ads (editable, with images), form proposal; edits save as a new version. */
export function CopyView({ versionId, pkg, flags, images, blocked, publishHref }: { versionId: string; pkg: CopyPackage; flags: Flag[]; images: BriefImage[]; blocked: string | null; publishHref: string }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const router = useRouter();
  const [draft, setDraft] = useState(pkg);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useLongTask();
  const update = (next: CopyPackage) => {
    setDraft(next);
    setDirty(true);
  };
  const setAd = (index: number, patch: Partial<Ad>) => update({ ...draft, ads: draft.ads.map((ad, i) => (i === index ? { ...ad, ...patch } : ad)) });
  const setForm = (patch: Partial<CopyPackage["form"]>) => update({ ...draft, form: { ...draft.form, ...patch } });
  const fieldLabel = (field: string) => (["headline", "description", "primaryText", "onImageText"].includes(field) ? t(`ad.${field}`) : t("form.questions"));
  const flagList = (ad: number | null) => {
    const own = flags.filter((f) => f.ad === ad);
    return (
      own.length > 0 && (
        <ul className="grid gap-1 text-sm text-warning">
          {own.map((f) => (
            <li key={`${f.field}-${f.message}`}>{t(`flags.${f.message}`, { field: fieldLabel(f.field) })}</li>
          ))}
        </ul>
      )
    );
  };
  const { form } = draft;

  return (
    <div className="grid gap-10">
      {/* Unsaved edits keep the save in view: the bar holds to the top of the page while the ads scroll under it. */}
      {/* The padding stays when it is not sticky, so the first edit does not shift the ads under the cursor. */}
      <div className={cn("z-10 -mx-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2 py-2", dirty && "sticky top-12 bg-background shadow-[inset_0_-1px_0_var(--border)] lg:top-0")}>
        <p className={cn("text-sm", dirty ? "font-medium" : "text-text-secondary")}>{dirty ? t("unsaved") : t("editHint")}</p>
        <Button
          type="button"
          disabled={!dirty}
          pending={pending}
          onClick={() =>
            startTransition(async () => {
              setError(null);
              const result = await saveEditedCopyAction(versionId, draft);
              if (!result.ok) return setError(errorText(result.error));
              router.replace(`?v=${result.versionId}`);
            })
          }
        >
          {t("saveVersion")}
        </Button>
        <FormMessage error={error} className="w-full" />
      </div>

      {draft.analysis && (
        <Panel variant="plain" headingLevel={3} aria-labelledby="analysis-title" title={<span id="analysis-title">{t("analysis.title")}</span>} bodyClassName="grid gap-4">
          <TextItem label={t("analysis.callout")} value={draft.analysis.callout} />
          <TextItem label={t("analysis.angle")} value={draft.analysis.angle} />
          <TextItem label={t("analysis.whyItWorks")} value={draft.analysis.whyItWorks} />
        </Panel>
      )}

      <Panel variant="plain" headingLevel={3} aria-labelledby="hooks-title" title={<span id="hooks-title">{t("hooks.title")}</span>}>
        <ol className="grid gap-4">
          {draft.hooks.map((hook, i) => (
            <li key={i}>
              <TextItem label={t("hooks.n", { n: i + 1 })} value={hook.text}>
                <Facts items={[t(`hookTypes.${hook.type}`), t(`buckets.${hook.bucket}`)]} />
              </TextItem>
            </li>
          ))}
        </ol>
      </Panel>

      {draft.ads.map((ad, i) => (
        <Panel
          key={i}
          variant="plain"
          headingLevel={3}
          aria-labelledby={`ad-${i}-title`}
          title={<span id={`ad-${i}-title`}>{t("ad.title", { n: i + 1 })}</span>}
          description={ad.angle}
          bodyClassName="grid gap-5"
        >
          <EditText id={`ad-${i}-primary`} label={t("ad.primaryText")} rows={6} value={ad.primaryText} onChange={(v) => setAd(i, { primaryText: v })} hint={t("ad.primaryHint", { max: LIMITS.primaryVisible })} />
          <div className="grid items-start gap-5 @2xl/main:grid-cols-2">
            <EditText id={`ad-${i}-headline`} label={t("ad.headline")} max={LIMITS.headline} value={ad.headline} onChange={(v) => setAd(i, { headline: v })} />
            <EditText id={`ad-${i}-description`} label={t("ad.description")} max={LIMITS.description} value={ad.description} onChange={(v) => setAd(i, { description: v })} />
          </div>
          <div className="grid w-full max-w-60 gap-1.5">
            <Label htmlFor={`ad-${i}-cta`}>{t("ad.cta")}</Label>
            <Select id={`ad-${i}-cta`} value={ad.cta} onValueChange={(v) => setAd(i, { cta: v as Ad["cta"] })} options={CTAS.map((c) => ({ value: c, label: t(`ctas.${c}`) }))} />
          </div>
          <EditText id={`ad-${i}-concept`} label={t("ad.concept")} rows={3} value={ad.image.concept} onChange={(v) => setAd(i, { image: { ...ad.image, concept: v } })} />
          <EditText
            id={`ad-${i}-onimage`}
            label={t("ad.onImageText")}
            value={ad.image.onImageText}
            onChange={(v) => setAd(i, { image: { ...ad.image, onImageText: v } })}
            hint={t("ad.onImageHint", { max: LIMITS.onImageWords })}
          />
          {ad.compliance.length > 0 && (
            <div className="grid gap-2">
              <h4 className={subhead}>{t("ad.compliance")}</h4>
              <ul className="grid gap-3">
                {ad.compliance.map((c, j) => (
                  <li key={j} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-0.5 text-sm">
                    <Badge variant={SEVERITY[c.severity]}>{t(`severity.${c.severity}`)}</Badge>
                    <p>{c.issue}</p>
                    {c.fix && <p className="col-start-2 text-text-secondary">{t("ad.fix", { fix: c.fix })}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {flagList(i)}
          <ImagesPanel versionId={versionId} adIndex={i} ad={pkg.ads[i]} images={images.filter((img) => img.adIndex === i)} blocked={blocked} publishHref={publishHref} />
        </Panel>
      ))}

      <Panel variant="plain" headingLevel={3} aria-labelledby="form-title" title={<span id="form-title">{t("form.title")}</span>} bodyClassName="grid gap-5">
        <TextItem label={t("form.type")} value={t(`form.types.${form.type}`)} />
        <TextItem label={t("form.reason")} value={form.reason} />
        <EditText id="form-intro-headline" label={t("form.introHeadline")} value={form.intro.headline} onChange={(v) => setForm({ intro: { ...form.intro, headline: v } })} />
        <EditText id="form-intro-text" label={t("form.introText")} rows={3} value={form.intro.text} onChange={(v) => setForm({ intro: { ...form.intro, text: v } })} />
        <TextItem label={t("form.prefill")} value={form.prefill.map((f) => t(`prefill.${f}`)).join(", ")} />
        <div className="grid gap-2">
          <h4 className={subhead}>{t("form.questions")}</h4>
          {form.questions.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("form.noQuestions")}</p>
          ) : (
            <ol className="grid gap-4">
              {form.questions.map((q, j) => (
                <li key={j}>
                  <TextItem label={t("form.question", { n: j + 1 })} value={q.text}>
                    <Facts items={[t(`form.kinds.${q.kind}`), q.qualifying && t("form.qualifying")]} />
                    {q.options.length > 0 && (
                      <ul className="grid list-disc gap-0.5 pt-1 pl-5 text-sm text-text-secondary">
                        {q.options.map((o, k) => (
                          <li key={k}>{o}</li>
                        ))}
                      </ul>
                    )}
                    {q.condition && <p className="pt-1 text-xs text-muted-foreground">{t("form.condition", { condition: q.condition })}</p>}
                  </TextItem>
                </li>
              ))}
            </ol>
          )}
        </div>
        {form.privacyNote && <TextItem label={t("form.privacy")} value={form.privacyNote} />}
        <EditText id="form-thanks-headline" label={t("form.thanksHeadline")} value={form.thankYou.headline} onChange={(v) => setForm({ thankYou: { ...form.thankYou, headline: v } })} />
        <EditText id="form-thanks-text" label={t("form.thanksText")} rows={3} value={form.thankYou.text} onChange={(v) => setForm({ thankYou: { ...form.thankYou, text: v } })} />
        <EditText id="form-thanks-cta" label={t("form.thanksCta")} value={form.thankYou.cta} onChange={(v) => setForm({ thankYou: { ...form.thankYou, cta: v } })} />
        {flagList(null)}
      </Panel>
    </div>
  );
}

/**
 * Image generation for one ad of the saved version, and its images (polled every 3 s while any is pending). A batch is
 * every image seen pending since the last batch settled; its done-of-N is a real denominator, so the water rises to it.
 * When it settles the panel says what came out and the next step (`publishHref`: where an image is chosen for the ad).
 */
export function ImagesPanel({ versionId, adIndex, ad, images, blocked, publishHref }: { versionId: string; adIndex: number; ad: Ad; images: BriefImage[]; blocked: string | null; publishHref?: string }) {
  const t = useTranslations("generator.images");
  const tg = useTranslations("generator");
  const errorText = useErrorText();
  const format = useFormatter();
  const router = useRouter();
  const stages = useGeneratorStages();
  const id = useId();
  const [model, setModel] = useState<string>(IMAGE_MODELS[0].id);
  const [shape, setShape] = useState<Format>("square");
  const [count, setCount] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState<Record<string, { status: BriefImage["status"]; error: string | null }>>({});
  const [pending, startTransition] = useLongTask();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const price = IMAGE_MODELS.find((m) => m.id === model)?.priceUsd ?? 0;
  const shown = images.map((img) => ({ ...img, ...live[img.id] }));
  const waiting = shown.filter((img) => img.status === "pending").map((img) => img.id);
  const waitingKey = waiting.join(",");
  // The batch: ids seen pending, kept after they settle so the end state can count them; a new batch starts when
  // images turn up pending after the last batch settled (adjusting state during render, as React documents).
  const [batch, setBatch] = useState<string[]>([]);
  const fresh = waiting.filter((imageId) => !batch.includes(imageId));
  const batchOpen = batch.some((imageId) => waiting.includes(imageId));
  if (fresh.length) setBatch(batchOpen ? [...batch, ...fresh] : fresh);
  const inBatch = shown.filter((img) => batch.includes(img.id));
  const settled = inBatch.filter((img) => img.status !== "pending").length;
  const made = inBatch.filter((img) => img.status === "done").length;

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
      const settled: typeof live = {};
      for (const [imageId, body] of answers) if (body && body.status !== "pending") settled[imageId] = body;
      if (Object.keys(settled).length) {
        setLive((prev) => ({ ...prev, ...settled }));
        router.refresh(); // month spend and costs changed
      } else timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 3000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waitingKey, router]);

  return (
    <div className="grid gap-4 pt-3">
      <h4 className={subhead}>{t("title")}</h4>
      <form
        className="grid items-end gap-3 @xl/main:grid-cols-[minmax(0,1fr)_7rem_5rem]"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setError(null);
            const result = await runLong("startImages", versionId, adIndex, model, shape, count);
            if (!result.ok) return setError(errorText(result.error));
            // No toast: the water below says it, where it happens.
            router.refresh();
          });
        }}
      >
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-model`}>{t("model")}</Label>
          <Select
            id={`${id}-model`}
            value={model}
            onValueChange={setModel}
            options={IMAGE_MODELS.map((m) => ({ value: m.id, label: MODEL_NAMES[m.id] ?? m.id, hint: t("perImage", { price: usd(m.priceUsd) }) }))}
          />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-format`}>{t("format")}</Label>
          <Select id={`${id}-format`} value={shape} onValueChange={(v) => setShape(v as Format)} options={(Object.keys(FORMATS) as Format[]).map((f) => ({ value: f, label: RATIOS[f] }))} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${id}-count`}>{t("count")}</Label>
          <Select id={`${id}-count`} value={String(count)} onValueChange={(v) => setCount(Number(v))} options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: format.number(n) }))} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 @xl/main:col-span-3">
          <Button type="submit" variant="secondary" pending={pending} disabled={blocked !== null} aria-describedby={blocked ? `${id}-blocked` : `${id}-estimate`}>
            {tg("generateImages")}
          </Button>
          <span id={`${id}-estimate`} className="text-xs text-text-secondary tabular-nums">
            {t("estimate", { cost: usd(price * count) })}
          </span>
        </div>
        {blocked && (
          <p id={`${id}-blocked`} className="text-sm text-warning @xl/main:col-span-3">
            {blocked}
          </p>
        )}
        <FormMessage error={error} className="@xl/main:col-span-3" />
      </form>
      <PhotoUpload place={{ versionId, adIndex }} onUploaded={() => router.refresh()} />

      {batchOpen ? (
        <TideProgress label={tg("progress.images", { count: inBatch.length })} value={settled} of={inBatch.length} stages={stages} current="images" expect={tg("progress.imagesExpect")} />
      ) : (
        inBatch.length > 0 && (
          // The end of the batch: what came out, and the one next step.
          <div role="status" className="grid justify-items-start gap-2 text-sm">
            <p className="text-pretty">
              {made === inBatch.length ? tg("progress.imagesDone", { count: made }) : made > 0 ? tg("progress.imagesPartial", { done: made, total: inBatch.length }) : tg("progress.imagesFailed")}
            </p>
            {made > 0 && publishHref && (
              <Link href={publishHref} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                {tg("progress.toPublish")}
              </Link>
            )}
          </div>
        )
      )}
      {shown.length > 0 && (
        <ul className="grid grid-cols-2 gap-x-3 gap-y-4 @3xl/main:grid-cols-3">
          {shown.map((img, n) => {
            const own = img.format === UPLOAD;
            return (
              <li key={img.id} className="grid content-start gap-1.5">
                {/* A hairline frame over the image, so a white image still reads as a tile on the paper. */}
                <div
                  className="relative overflow-hidden rounded-xs bg-muted after:pointer-events-none after:absolute after:inset-0 after:rounded-xs after:shadow-[inset_0_0_0_1px_var(--border)] after:content-['']"
                  style={{ aspectRatio: `${img.width} / ${img.height}` }}
                >
                  {img.status === "done" ? (
                    // The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/generator/images/${img.id}`} alt={own ? t("ownAlt", { n: n + 1 }) : t("alt", { concept: cut(ad.image.concept, 150) })} width={img.width} height={img.height} loading="lazy" className="size-full object-cover" />
                  ) : img.status === "pending" ? (
                    <div className="grid size-full place-content-center justify-items-center gap-2 p-2 text-center text-xs text-text-secondary">
                      <ProgressWave />
                      {t("pending")}
                    </div>
                  ) : (
                    <div className="grid size-full place-items-center p-3 text-center text-xs text-destructive">
                      {img.status === "refused" ? t("refused") : t("failed", { reason: errorText(img.error ?? "generic") })}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
                  <span className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
                    <span>{own ? t("own") : (MODEL_NAMES[img.model] ?? img.model)}</span>
                    <span>{own ? `${img.width} × ${img.height}` : RATIOS[img.format as Format]}</span>
                    {!own && <span>{usd(img.cost)}</span>}
                  </span>
                  {img.status === "done" && (
                    <a href={`/api/generator/images/${img.id}`} download className="text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                      {t("download")}
                      <span className="sr-only"> {t("imageN", { n: n + 1 })}</span>
                    </a>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
