"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useId, useState } from "react";
import { AdImage } from "@/components/ad-parts";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import type { Brief } from "@/lib/ad-generator/schema";
import type { BriefDetail, WinnerAd } from "@/lib/ad-generator/service";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { createBriefAction, deleteBriefAction, setReferenceCopyAction, setWinnerReferenceAction } from "../actions";
import { useGeneratorStages } from "./copy-view";

const MAX_UPLOAD = 10 * 1024 * 1024;
// An inset shadow is painted under an <img>'s pixels; the outline is drawn over them, so a white ad keeps its edge.
const thumb = "size-10 shrink-0 rounded-xs outline -outline-offset-1 outline-border";

export function DeleteBrief({ id, name }: { id: string; name: string }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  return (
    <ConfirmRemove
      label={t("deleteBrief")}
      title={t("deleteBriefTitle", { name })}
      body={t("deleteBriefBody")}
      confirm={t("deleteBrief")}
      onConfirm={async () => {
        const result = await deleteBriefAction(id);
        if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
        toast({ title: t("briefDeleted", { name }) });
        router.push("/generator");
      }}
    />
  );
}

/** A new brief with the same fields; references and versions stay with the original. */
export function DuplicateBrief({ name, brief }: { name: string; brief: Brief }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useLongTask();
  return (
    <Button
      type="button"
      variant="secondary"
      pending={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await createBriefAction({ ...brief, name: t("copyOf", { name }).slice(0, 200) });
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          router.push(`/generator/${result.id}`);
        })
      }
    >
      {t("duplicate")}
    </Button>
  );
}

/**
 * "Generate copy": a long action (up to a minute) that leaves the rest of the page usable, then shows the new version.
 * While it runs the water swells (no denominator: one request) under the button; it fades in after the async
 * threshold, so a quick refusal never flashes it. `primary` while the brief has no copy yet: then it is the next step.
 */
export function GenerateCopy({ briefId, blocked, estimate, primary }: { briefId: string; blocked: string | null; estimate: string; primary: boolean }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const stages = useGeneratorStages();
  const [focus, setFocus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useLongTask();
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(null);
          const result = await runLong("generateCopy", briefId, focus.trim() || undefined);
          if (!result.ok) return setError(errorText(result.error));
          setFocus("");
          toast({ title: t("progress.copyDone") });
          router.replace(`/generator/${briefId}?v=${result.versionId}`);
        });
      }}
    >
      <Field id="copy-focus" label={t("focus")} help={t("focusHelp")} maxLength={500} value={focus} onChange={(e) => setFocus(e.target.value)} />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" variant={primary ? "default" : "secondary"} pending={pending} disabled={blocked !== null} aria-describedby={blocked ? "copy-blocked" : "copy-estimate"}>
          {t("generateCopy")}
        </Button>
        <span id="copy-estimate" className="text-xs text-text-secondary tabular-nums">
          {t("estimate", { cost: estimate })}
        </span>
      </div>
      <TideProgress active={pending} label={t("generatingCopy")} stages={stages} current="copy" expect={t("progress.copyExpect")} />
      {blocked && (
        <p id="copy-blocked" className="text-sm text-warning">
          {blocked}
        </p>
      )}
      <FormMessage error={error} />
    </form>
  );
}

/** Process water appears after the async threshold (DESIGN §9: progress after 300 ms), as an opacity fade only. */

/** The brief's reference: a known winning ad, or an uploaded image, plus optional pasted copy. */
export function ReferencePicker({
  briefId,
  reference,
  referenceCopy,
  winners,
  winnerPreview,
}: {
  briefId: string;
  reference: BriefDetail["reference"];
  referenceCopy: string | null;
  winners: WinnerAd[];
  /** The winner ad as it looks (feature 008), rendered on the server. */
  winnerPreview?: ReactNode;
}) {
  const t = useTranslations("generator.reference");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [copy, setCopy] = useState(referenceCopy ?? "");
  const [pending, startTransition] = useLongTask();
  // Which control started the work, so only that one shows progress.
  const [busy, setBusy] = useState<string | null>(null);
  const run = (what: string, work: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(what);
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return toast({ title: errorText(result.error ?? "generic"), variant: "error" });
      toast({ title: done });
    });
  };
  const money = (value: number | null, currency: string | null) =>
    value === null ? "—" : format.number(value, currency ? { style: "currency", currency } : { maximumFractionDigits: 2 });
  const winner = reference?.kind === "winner" ? reference : null;
  const working = (what: string) => pending && busy === what;

  return (
    <div className="grid gap-6">
      <div className="flex min-h-10 items-center justify-between gap-3 text-sm">
        {winner ? (
          <span className="flex min-w-0 items-center gap-3">
            <AdImage adId={winner.adId} image={winner.hasThumbnail ? "thumbnail" : null} alt="" className={thumb} />
            <span className="min-w-0 truncate font-medium">{t("currentWinner", { name: winner.adName ?? winner.adId })}</span>
          </span>
        ) : (
          <span className="text-text-secondary">{reference ? t("currentUpload") : t("none")}</span>
        )}
        {reference && (
          <Button type="button" variant="ghost" size="sm" pending={working("clear")} disabled={pending && !working("clear")} onClick={() => run("clear", () => setWinnerReferenceAction(briefId, null), t("cleared"))}>
            {t("clear")}
          </Button>
        )}
      </div>

      {winner && winnerPreview}

      <details className="grid">
        <summary className="w-fit cursor-pointer text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("winners", { count: winners.length })}</summary>
        {winners.length === 0 ? (
          <p className="pt-3 text-sm text-text-secondary">{t("noWinners")}</p>
        ) : (
          <ul className="grid max-h-[28rem] gap-4 overflow-y-auto pt-3">
            {winners.map((w) => {
              const current = winner?.adId === w.adId;
              return (
                <li key={w.adId} className="flex items-start gap-3 text-sm">
                  <AdImage adId={w.adId} image={w.hasThumbnail ? "thumbnail" : null} alt="" className={thumb} />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate font-medium">{w.name ?? w.adId}</span>
                    {(w.campaignName || w.adAccountName) && (
                      <span className="flex min-w-0 gap-x-3 text-xs text-muted-foreground">
                        {w.campaignName && <span className="truncate">{w.campaignName}</span>}
                        {w.adAccountName && <span className="shrink-0">{w.adAccountName}</span>}
                      </span>
                    )}
                    <span className="text-xs text-text-secondary tabular-nums">
                      {t("metrics", { cpl: money(w.cpl, w.currency), cpq: money(w.costPerQualified, w.currency), leads: w.leads, qualified: w.qualified })}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    pending={working(w.adId)}
                    disabled={current || (pending && !working(w.adId))}
                    aria-label={t("useFor", { name: w.name ?? w.adId })}
                    onClick={() => run(w.adId, () => setWinnerReferenceAction(briefId, w.adId), t("set"))}
                  >
                    {current ? t("inUse") : t("use")}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </details>

      <form
        className="grid gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!file) return;
          if (file.size > MAX_UPLOAD) return toast({ title: errorText("image_too_large"), variant: "error" });
          run(
            "upload",
            async () => {
              const body = new FormData();
              body.set("image", file);
              const response = await fetch(`/api/generator/briefs/${briefId}/reference`, { method: "POST", body }).catch(() => null);
              const result = (await response?.json().catch(() => null)) ?? { ok: false, error: "generic" };
              if (result.ok) {
                setFile(null);
                router.refresh();
              }
              return result;
            },
            t("uploaded"),
          );
        }}
      >
        <Label htmlFor={fileId}>{t("upload")}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            id={fileId}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            required
            aria-describedby={`${fileId}-help`}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            className="max-w-full min-w-0 flex-1 py-1 file:cursor-pointer"
          />
          <Button type="submit" variant="secondary" pending={working("upload")} disabled={!file || (pending && !working("upload"))}>
            {t("uploadButton")}
          </Button>
        </div>
        <p id={`${fileId}-help`} className="text-xs text-muted-foreground">
          {t("uploadHelp")}
        </p>
      </form>

      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run("copy", () => setReferenceCopyAction(briefId, copy), t("copySaved"));
        }}
      >
        <Textarea id="reference-copy" label={t("copy")} help={t("copyHelp")} rows={4} maxLength={5000} value={copy} onChange={(e) => setCopy(e.target.value)} />
        <Button type="submit" variant="secondary" className="w-fit" pending={working("copy")} disabled={pending && !working("copy")}>
          {t("saveCopy")}
        </Button>
      </form>
    </div>
  );
}
