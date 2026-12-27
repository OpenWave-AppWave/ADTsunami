"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { FormMessage } from "@/components/form-message";
import { useLeaveGuard } from "@/components/leave-guard";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { MAX_COMMENT } from "@/lib/report/limits";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { useSendingKey } from "@/lib/use-sending-key";
import { approveReportAction, deleteReportAction, remakeReportAction, saveCommentAction } from "./actions";

const Writing = createContext<{ writing: boolean; setWriting: (writing: boolean) => void }>({ writing: false, setWriting: () => {} });
/** Around a report's page: while the AI writes for the report as it is, its form does not change it. */
export function WhileWriting({ children }: { children: ReactNode }) {
  const [writing, setWriting] = useState(false);
  return <Writing value={{ writing, setWriting }}>{children}</Writing>;
}
export const useWriting = () => useContext(Writing).writing;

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
export function CommentEditor({ id, account, version, saved, draft, client }: { id: string; account: string; version: number; saved: string; /** Not approved yet. */ draft: boolean; client: boolean }) {
  const t = useTranslations("reports.comment");
  const errorText = useErrorText();
  const toast = useToast();
  const router = useRouter();
  const [comment, setComment] = useState(saved);
  const [kept, setKept] = useState(saved);
  const [sent, setSent] = useState(saved);
  const [reader, setReader] = useState({ account, client });
  /** What a colleague saved while something else stood in the field: the member chooses. */
  const [theirs, setTheirs] = useState<string | null>(null);
  if (reader.account !== account || reader.client !== client) {
    setReader({ account, client });
    // Written for the team or about another account: not for this reader, saved or not.
    if (reader.account !== account || client) {
      setComment(saved);
      setKept(saved);
      setTheirs(null);
    }
  } else if (saved !== kept) {
    // The page came back with another saved text: it takes the place of the old one, never of what is not saved yet.
    setKept(saved);
    if (comment === kept) setComment(saved);
    else setTheirs(saved === comment || saved === sent ? null : saved);
  }
  const { setWriting } = useContext(Writing);
  const latest = useRef(version);
  useEffect(() => {
    latest.current = version;
  }, [version]);
  const [error, setError] = useState<string | null>(null);
  const [writing, startWriting] = useLongTask();
  const sending = useSendingKey();
  const [saving, startSaving] = useLongTask();
  const [approving, startApproving] = useLongTask();
  const busy = writing || saving || approving || theirs !== null;
  const changed = comment !== saved;
  /** Saved here, while the page is still on its way back with it. */
  const [done, setDone] = useState(saved);
  const guard = useLeaveGuard(changed && comment !== done);

  const send = (run: () => Promise<{ ok: true } | { ok: false; error: string }>, message: string) => async () => {
    setError(null);
    setSent(comment);
    const result = await run();
    if (!result.ok) {
      setError(errorText(result.error));
      // Shows what the colleague changed; what stands in the field stays.
      if (result.error === "report_changed") router.refresh();
      return;
    }
    setDone(comment);
    toast({ title: message });
    router.refresh();
  };
  return (
    <div className="grid gap-4">
      {client && <p className="max-w-prose bg-warning-bg px-3 py-2 text-sm text-warning">{t("client")}</p>}
      <Textarea id="report-comment" label={t("label")} help={t("help")} rows={9} maxLength={MAX_COMMENT} value={comment} disabled={writing} onChange={(e) => setComment(e.target.value)} className="text-base leading-6 @xl/main:text-sm @xl/main:leading-6" />
      {theirs !== null && (
        <div role="alert" className="grid max-w-prose gap-2 bg-warning-bg px-3 py-2 text-sm">
          <p className="text-warning">{t(theirs ? "theirs" : "theirsNone")}</p>
          {theirs && <blockquote className="max-h-60 overflow-auto border-l-2 border-border-strong pl-3 whitespace-pre-wrap break-words">{theirs}</blockquote>}
          <div className="flex flex-wrap gap-2">
            {theirs && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  setComment(theirs);
                  setTheirs(null);
                  setError(null);
                }}
              >
                {t("useTheirs")}
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setTheirs(null);
                setError(null);
              }}
            >
              {t("keepMine")}
            </Button>
          </div>
        </div>
      )}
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
              setWriting(true);
              const result = await runLong("draftComment", id, version, sending.take(`${version}`)).finally(() => setWriting(false));
              if (result.ok) sending.done(`${version}`);
              else if (result.error !== "report_draft_twice") sending.drop();
              if (!result.ok || result.version !== latest.current) {
                setError(errorText(result.ok ? "report_draft_stale" : result.error));
                if (result.ok || result.error === "report_draft_stale") router.refresh();
                return;
              }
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
      {guard}
    </div>
  );
}
