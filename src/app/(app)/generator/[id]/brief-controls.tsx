"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useId, useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { useErrorText } from "@/lib/error-text";
import { LeadThumb } from "@/app/(app)/leads/lead-parts";
import type { Brief } from "@/lib/ad-generator/schema";
import type { BriefDetail, WinnerAd } from "@/lib/ad-generator/service";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { createBriefAction, deleteBriefAction, setReferenceCopyAction, setWinnerReferenceAction } from "../actions";

const MAX_UPLOAD = 10 * 1024 * 1024;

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

/** "Generate copy": a long action (up to a minute) that leaves the rest of the page usable, then shows the new version. */
export function GenerateCopy({ briefId, blocked, estimate }: { briefId: string; blocked: string | null; estimate: string }) {
  const t = useTranslations("generator");
  const errorText = useErrorText();
  const router = useRouter();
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
          router.replace(`/generator/${briefId}?v=${result.versionId}`);
        });
      }}
    >
      <Field id="copy-focus" label={t("focus")} help={t("focusHelp")} maxLength={500} value={focus} onChange={(e) => setFocus(e.target.value)} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="submit" pending={pending} disabled={blocked !== null} aria-describedby={blocked ? "copy-blocked" : "copy-estimate"}>
          {t("generateCopy")}
        </Button>
        <span id="copy-estimate" className="text-xs text-muted-foreground">
          {t("estimate", { cost: estimate })}
        </span>
      </div>
      {blocked && (
        <p id="copy-blocked" className="text-sm text-warning">
          {blocked}
        </p>
      )}
      {pending && (
        <p role="status" className="text-sm text-text-secondary">
          {t("generatingCopy")}
        </p>
      )}
      {error && <FormMessage error={error} />}
    </form>
  );
}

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
  const run = (work: () => Promise<{ ok: boolean; error?: string }>, done: string) =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) return toast({ title: errorText(result.error ?? "generic"), variant: "error" });
      toast({ title: done });
    });
  const money = (value: number | null, currency: string | null) =>
    value === null ? "—" : format.number(value, currency ? { style: "currency", currency } : { maximumFractionDigits: 2 });
  const winner = reference?.kind === "winner" ? reference : null;

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
        {winner ? (
          <span className="flex min-w-0 items-center gap-3">
            <LeadThumb adId={winner.adId} adName={winner.adName} hasThumbnail={winner.hasThumbnail} organic={false} size={40} />
            <span className="min-w-0 truncate">{t("currentWinner", { name: winner.adName ?? winner.adId })}</span>
          </span>
        ) : (
          <span className="text-text-secondary">{reference ? t("currentUpload") : t("none")}</span>
        )}
        {reference && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => run(() => setWinnerReferenceAction(briefId, null), t("cleared"))}>
            {t("clear")}
          </Button>
        )}
      </div>

      {winner && winnerPreview}

      <details className="grid gap-2">
        <summary className="cursor-pointer text-sm font-medium">{t("winners", { count: winners.length })}</summary>
        {winners.length === 0 ? (
          <p className="pt-2 text-sm text-muted-foreground">{t("noWinners")}</p>
        ) : (
          <ul className="grid max-h-[28rem] gap-2 overflow-y-auto pt-2">
            {winners.map((w) => {
              const current = winner?.adId === w.adId;
              return (
                <li key={w.adId} className="flex items-center gap-3 rounded-md border border-border p-2 text-sm">
                  <LeadThumb adId={w.adId} adName={w.name} hasThumbnail={w.hasThumbnail} organic={false} size={40} />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="truncate font-medium">{w.name ?? w.adId}</span>
                    <span className="truncate text-xs text-muted-foreground">{[w.campaignName, w.adAccountName].filter(Boolean).join(" · ")}</span>
                    <span className="text-xs text-text-secondary tabular-nums">
                      {t("metrics", { cpl: money(w.cpl, w.currency), cpq: money(w.costPerQualified, w.currency), leads: w.leads, qualified: w.qualified })}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={pending || current}
                    aria-label={t("useFor", { name: w.name ?? w.adId })}
                    onClick={() => run(() => setWinnerReferenceAction(briefId, w.adId), t("set"))}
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
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!file) return;
          if (file.size > MAX_UPLOAD) return toast({ title: errorText("image_too_large"), variant: "error" });
          run(async () => {
            const body = new FormData();
            body.set("image", file);
            const response = await fetch(`/api/generator/briefs/${briefId}/reference`, { method: "POST", body }).catch(() => null);
            const result = (await response?.json().catch(() => null)) ?? { ok: false, error: "generic" };
            if (result.ok) {
              setFile(null);
              router.refresh();
            }
            return result;
          }, t("uploaded"));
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
            className="w-full max-w-full min-w-0 flex-1 file:mr-3 file:h-full file:cursor-pointer file:rounded-md file:border-0 file:bg-secondary file:px-3 file:text-sm file:font-medium file:text-secondary-foreground"
          />
          <Button type="submit" variant="secondary" disabled={pending || !file}>
            {t("uploadButton")}
          </Button>
        </div>
        <p id={`${fileId}-help`} className="text-xs text-muted-foreground">
          {t("uploadHelp")}
        </p>
      </form>

      <form
        className="grid gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => setReferenceCopyAction(briefId, copy), t("copySaved"));
        }}
      >
        <Textarea id="reference-copy" label={t("copy")} help={t("copyHelp")} rows={4} maxLength={5000} value={copy} onChange={(e) => setCopy(e.target.value)} />
        <div>
          <Button type="submit" variant="secondary" disabled={pending}>
            {t("saveCopy")}
          </Button>
        </div>
      </form>
    </div>
  );
}
