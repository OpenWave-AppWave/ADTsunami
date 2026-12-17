"use client";

import { Copy, Download } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "cn";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/app/(app)/integrations/meta-form";
import { FORMATS, type Format, IMAGE_MODELS } from "@/lib/ad-generator/constants";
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

function CopyButton({ value, label }: { value: string; label: string }) {
  const t = useTranslations("generator");
  const toast = useToast();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t("copyField", { field: label })}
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
  );
}

/** One editable text with its copy button; `max` adds a live counter that turns to a warning past the limit. */
function EditText({ id, label, value, onChange, max, rows, hint }: { id: string; label: string; value: string; onChange: (value: string) => void; max?: number; rows?: number; hint?: string }) {
  const t = useTranslations("generator");
  const over = max !== undefined && value.length > max;
  const describedBy = [max !== undefined && `${id}-count`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  const control = cn(
    "w-full rounded-md border border-input bg-field px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
    over && "border-warning",
  );
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <CopyButton value={value} label={label} />
      </div>
      {rows ? (
        <textarea id={id} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy} className={cn(control, "py-2")} />
      ) : (
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={describedBy} className={cn(over && "border-warning")} />
      )}
      {(max !== undefined || hint) && (
        <div className="flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
          {hint && <span id={`${id}-hint`}>{hint}</span>}
          {max !== undefined && (
            <span id={`${id}-count`} className={cn("ml-auto tabular-nums", over && "font-medium text-warning")}>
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
    <div className="flex items-start justify-between gap-2">
      <div className="grid min-w-0 gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</p>
        {children}
      </div>
      {value && <CopyButton value={value} label={label} />}
    </div>
  );
}

/** The shown version: analysis, hooks, ads (editable, with images), form proposal; edits save as a new version. */
export function CopyView({ versionId, pkg, flags, images, blocked }: { versionId: string; pkg: CopyPackage; flags: Flag[]; images: BriefImage[]; blocked: string | null }) {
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
    <div className="grid gap-6">
      <div className="glass-dense sticky top-16 z-10 md:top-2 flex flex-wrap items-center justify-between gap-3 rounded-lg p-3">
        <p className="text-sm text-text-secondary">{dirty ? t("unsaved") : t("editHint")}</p>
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
        {error && <FormMessage error={error} className="w-full" />}
      </div>

      {draft.analysis && (
        <Panel id="analysis" title={t("analysis.title")}>
          <TextItem label={t("analysis.callout")} value={draft.analysis.callout} />
          <TextItem label={t("analysis.angle")} value={draft.analysis.angle} />
          <TextItem label={t("analysis.whyItWorks")} value={draft.analysis.whyItWorks} />
        </Panel>
      )}

      <Panel id="hooks" title={t("hooks.title")}>
        <ol className="grid gap-3">
          {draft.hooks.map((hook, i) => (
            <li key={i}>
              <TextItem label={t("hooks.n", { n: i + 1 })} value={hook.text}>
                <span className="flex flex-wrap gap-1.5 pt-1">
                  <Badge variant="outline">{t(`hookTypes.${hook.type}`)}</Badge>
                  <Badge variant="outline">{t(`buckets.${hook.bucket}`)}</Badge>
                </span>
              </TextItem>
            </li>
          ))}
        </ol>
      </Panel>

      {draft.ads.map((ad, i) => (
        <Panel key={i} id={`ad-${i}`} title={t("ad.title", { n: i + 1 })} intro={ad.angle}>
          <EditText id={`ad-${i}-primary`} label={t("ad.primaryText")} rows={6} value={ad.primaryText} onChange={(v) => setAd(i, { primaryText: v })} hint={t("ad.primaryHint", { max: LIMITS.primaryVisible })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <EditText id={`ad-${i}-headline`} label={t("ad.headline")} max={LIMITS.headline} value={ad.headline} onChange={(v) => setAd(i, { headline: v })} />
            <EditText id={`ad-${i}-description`} label={t("ad.description")} max={LIMITS.description} value={ad.description} onChange={(v) => setAd(i, { description: v })} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`ad-${i}-cta`}>{t("ad.cta")}</Label>
            <NativeSelect id={`ad-${i}-cta`} value={ad.cta} onChange={(e) => setAd(i, { cta: e.target.value as Ad["cta"] })} className="max-w-60">
              {CTAS.map((c) => (
                <option key={c} value={c}>
                  {t(`ctas.${c}`)}
                </option>
              ))}
            </NativeSelect>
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
              <h4 className="text-sm font-semibold">{t("ad.compliance")}</h4>
              <ul className="grid gap-2">
                {ad.compliance.map((c, j) => (
                  <li key={j} className="grid gap-1 rounded-md border border-border p-3 text-sm">
                    <Badge variant={SEVERITY[c.severity]}>{t(`severity.${c.severity}`)}</Badge>
                    <p>{c.issue}</p>
                    {c.fix && <p className="text-text-secondary">{t("ad.fix", { fix: c.fix })}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {flagList(i)}
          <ImagesPanel versionId={versionId} adIndex={i} ad={pkg.ads[i]} images={images.filter((img) => img.adIndex === i)} blocked={blocked} />
        </Panel>
      ))}

      <Panel id="form" title={t("form.title")}>
        <TextItem label={t("form.type")} value={t(`form.types.${form.type}`)} />
        <TextItem label={t("form.reason")} value={form.reason} />
        <EditText id="form-intro-headline" label={t("form.introHeadline")} value={form.intro.headline} onChange={(v) => setForm({ intro: { ...form.intro, headline: v } })} />
        <EditText id="form-intro-text" label={t("form.introText")} rows={3} value={form.intro.text} onChange={(v) => setForm({ intro: { ...form.intro, text: v } })} />
        <TextItem label={t("form.prefill")} value={form.prefill.map((f) => t(`prefill.${f}`)).join(", ")} />
        <div className="grid gap-2">
          <h4 className="text-sm font-semibold">{t("form.questions")}</h4>
          {form.questions.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("form.noQuestions")}</p>
          ) : (
            <ol className="grid gap-3">
              {form.questions.map((q, j) => (
                <li key={j} className="rounded-md border border-border p-3">
                  <TextItem label={t("form.question", { n: j + 1 })} value={q.text}>
                    <span className="flex flex-wrap gap-1.5 pt-1">
                      <Badge variant="outline">{t(`form.kinds.${q.kind}`)}</Badge>
                      {q.qualifying && <Badge variant="outline">{t("form.qualifying")}</Badge>}
                    </span>
                    {q.options.length > 0 && (
                      <ul className="list-disc pt-1 pl-5 text-sm text-text-secondary">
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

function Panel({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-title`} className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h3 id={`${id}-title`} className="text-base font-semibold">
          {title}
        </h3>
        {intro && <p className="text-sm text-text-secondary">{intro}</p>}
      </div>
      {children}
    </section>
  );
}

/** Image generation for one ad of the saved version, and its images (polled every 3 s while any is pending). */
function ImagesPanel({ versionId, adIndex, ad, images, blocked }: { versionId: string; adIndex: number; ad: Ad; images: BriefImage[]; blocked: string | null }) {
  const t = useTranslations("generator.images");
  const tg = useTranslations("generator");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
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
    <div className="grid gap-4 border-t border-border pt-4">
      <h4 className="text-sm font-semibold">{t("title")}</h4>
      <form
        className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_6rem]"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setError(null);
            const result = await runLong("startImages", versionId, adIndex, model, shape, count);
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("queued", { count }) });
            router.refresh();
          });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-model`}>{t("model")}</Label>
          <NativeSelect id={`${id}-model`} value={model} onChange={(e) => setModel(e.target.value)}>
            {IMAGE_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {t("modelOption", { name: MODEL_NAMES[m.id] ?? m.id, price: usd(m.priceUsd) })}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-format`}>{t("format")}</Label>
          <NativeSelect id={`${id}-format`} value={shape} onChange={(e) => setShape(e.target.value as Format)}>
            {(Object.keys(FORMATS) as Format[]).map((f) => (
              <option key={f} value={f}>
                {RATIOS[f]}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-count`}>{t("count")}</Label>
          <NativeSelect id={`${id}-count`} value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-3">
          <Button type="submit" variant="secondary" pending={pending} disabled={blocked !== null} aria-describedby={blocked ? `${id}-blocked` : `${id}-estimate`}>
            {tg("generateImages")}
          </Button>
          <span id={`${id}-estimate`} className="text-xs text-muted-foreground">
            {t("estimate", { cost: usd(price * count) })}
          </span>
        </div>
        {blocked && (
          <p id={`${id}-blocked`} className="text-sm text-warning sm:col-span-3">
            {blocked}
          </p>
        )}
        {error && <FormMessage error={error} className="sm:col-span-3" />}
      </form>

      <p role="status" className="text-sm text-text-secondary empty:hidden">
        {waiting.length > 0 && t("waiting", { count: waiting.length })}
      </p>
      {shown.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
          {shown.map((img, n) => {
            const size = FORMATS[img.format];
            return (
              <li key={img.id} className="grid content-start gap-1.5">
                <div className="overflow-hidden rounded-md border border-border bg-muted" style={{ aspectRatio: `${size.width} / ${size.height}` }}>
                  {img.status === "done" ? (
                    // The image route needs the member's session cookie and serves fixed image bytes; next/image adds nothing.
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={`/api/generator/images/${img.id}`} alt={t("alt", { concept: cut(ad.image.concept, 150) })} width={size.width} height={size.height} loading="lazy" className="size-full object-cover" />
                  ) : (
                    <div className={cn("grid size-full place-items-center p-2 text-center text-xs", img.status === "pending" ? "animate-pulse text-text-secondary" : "text-warning")}>
                      {img.status === "pending" ? t("pending") : img.status === "refused" ? t("refused") : t("failed", { reason: errorText(img.error ?? "generic") })}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
                  <span>
                    {MODEL_NAMES[img.model] ?? img.model} · {RATIOS[img.format]}
                    {img.cost !== null && ` · ${usd(img.cost)}`}
                  </span>
                  {img.status === "done" && (
                    <a href={`/api/generator/images/${img.id}`} download className="inline-flex items-center gap-1 font-medium text-foreground hover:underline">
                      <Download aria-hidden className="size-3.5" />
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
