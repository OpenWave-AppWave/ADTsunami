"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { MAX_COMMENT } from "@/lib/report/limits";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { approveReportAction, deleteReportAction, remakeReportAction, saveCommentAction } from "./actions";

/** Makes a report again from its frozen figures. */
export function Remake({ id, failed }: { id: string; failed: boolean }) {
  const t = useTranslations("reports");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useLongTask();
  return (
    <Button
      type="button"
      pending={pending}
      onClick={() =>
        start(async () => {
          const result = await remakeReportAction(id);
          if (!result.ok) toast({ title: errorText(result.error), variant: "error" });
          router.refresh();
        })
      }
    >
      {t(failed ? "retry" : "again")}
    </Button>
  );
}

export function DeleteReport({ id, name, back = false }: { id: string; name: string; /** From the report's own page, which goes with it. */ back?: boolean }) {
  const t = useTranslations("reports");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  return (
    <ConfirmRemove
      size="sm"
      label={t("remove")}
      ariaLabel={t("removeNamed", { name })}
      title={t("removeTitle")}
      body={t("removeBody", { name })}
      confirm={t("remove")}
      onConfirm={async () => {
        const result = await deleteReportAction(id);
        if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
        toast({ title: t("removed") });
        if (back) router.push("/analysis/reports");
        else router.refresh();
      }}
    />
  );
}

/** The comment, the AI's draft of it and the approval, which covers exactly what stands in the field. */
export function CommentEditor({ id, version, saved, draft, client }: { id: string; version: number; saved: string; /** Not approved yet. */ draft: boolean; client: boolean }) {
  const t = useTranslations("reports.comment");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [comment, setComment] = useState(saved);
  const [kept, setKept] = useState(saved);
  // The page came back with another saved text: it takes the place of the old one, never of what is not saved yet.
  if (saved !== kept) {
    setKept(saved);
    if (comment === kept) setComment(saved);
  }
  const [error, setError] = useState<string | null>(null);
  const [writing, startWriting] = useLongTask();
  const [saving, startSaving] = useLongTask();
  const [approving, startApproving] = useLongTask();
  const busy = writing || saving || approving;
  const changed = comment !== saved;

  const send = (run: () => Promise<{ ok: true } | { ok: false; error: string }>, done: string) => async () => {
    setError(null);
    const result = await run();
    if (!result.ok) return setError(errorText(result.error));
    toast({ title: done });
    router.refresh();
  };
  return (
    <div className="grid gap-4">
      {client && <p className="max-w-prose bg-warning-bg px-3 py-2 text-sm text-warning">{t("client")}</p>}
      <Textarea id="report-comment" label={t("label")} help={t("help")} rows={9} maxLength={MAX_COMMENT} value={comment} disabled={writing} onChange={(e) => setComment(e.target.value)} className="text-base leading-6 @xl/main:text-sm @xl/main:leading-6" />
      <div className="grid justify-items-start gap-1.5">
        <Button
          type="button"
          variant="secondary"
          pending={writing}
          disabled={busy && !writing}
          aria-describedby="report-ai-help"
          onClick={() =>
            startWriting(async () => {
              setError(null);
              const result = await runLong("draftComment", id);
              if (!result.ok) return setError(errorText(result.error));
              setComment((own) => [own.trim(), result.comment].filter(Boolean).join("\n\n").slice(0, MAX_COMMENT));
              toast({ title: t("written") });
            })
          }
        >
          {t("ai")}
        </Button>
        <p id="report-ai-help" className="text-xs text-muted-foreground">
          {t("aiHelp")}
        </p>
        <TideProgress active={writing} label={t("writing")} className="w-full max-w-md" />
      </div>
      {!draft && <p className="max-w-prose text-sm text-text-secondary">{t("undo")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {draft && (
          <Button type="button" pending={approving} disabled={busy && !approving} onClick={() => startApproving(send(() => approveReportAction(id, version, comment), t("approved")))}>
            {t("approve")}
          </Button>
        )}
        <Button type="button" variant="secondary" pending={saving} disabled={!changed || (busy && !saving)} onClick={() => startSaving(send(() => saveCommentAction(id, version, comment), t("saved")))}>
          {t("save")}
        </Button>
      </div>
      <FormMessage error={error ?? undefined} />
    </div>
  );
}
