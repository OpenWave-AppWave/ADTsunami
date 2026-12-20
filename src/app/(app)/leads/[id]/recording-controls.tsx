"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ConfirmRemove } from "@/app/(app)/integrations/meta-form";
import { FormMessage } from "@/components/form-message";
import { type TideStage, TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { deleteRecordingAction, retryRecordingAction } from "../actions";

const NS = "leads.detail.recordings";
const MAX_BYTES = 1024 ** 3;
type Answer = { ok: true; id?: string; chunkBytes?: number; received?: number; done?: boolean } | { ok: false; error: string };

/** A recording's way: sent from this browser, then transcribed and summarised on the server, then ready. */
export function useRecordingStages(): TideStage[] {
  const t = useTranslations(`${NS}.progress.stages`);
  return [
    { key: "upload", label: t("upload") },
    { key: "transcribe", label: t("transcribe") },
    { key: "done", label: t("done") },
  ];
}

/** One request with upload progress (fetch has none); resolves to the JSON answer or a network/status code. */
function send(method: "POST" | "PUT", url: string, body: Blob | string, onProgress: (loaded: number) => void): Promise<Answer> {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  const xhr = new XMLHttpRequest();
  xhr.open(method, url);
  xhr.setRequestHeader("Content-Type", typeof body === "string" ? "application/json" : "application/octet-stream");
  xhr.upload.onprogress = (e) => onProgress(e.loaded);
  xhr.onload = () => {
    try {
      resolve(JSON.parse(xhr.responseText) as Answer);
    } catch {
      resolve({ ok: false, error: `http_${xhr.status}` });
    }
  };
  xhr.onerror = () => resolve({ ok: false, error: "network" });
  xhr.send(body);
  return promise;
}

/**
 * Uploads an audio or video file to the lead in parts (each a short request, so a 1 GB file passes proxies and
 * timeouts; a dropped part is sent again once), with progress. The worker then transcribes it.
 * The file input itself stays the labelled, focusable control (keyboard, screen readers, tests); what shows is a
 * Button and the chosen file's name, in the product's words instead of the browser's "Choose file / No file chosen".
 */
export function RecordingUpload({ leadId }: { leadId: string }) {
  const t = useTranslations(NS);
  const errorText = useErrorText(NS);
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string>();

  async function upload(chosen: File) {
    setError(undefined);
    if (chosen.size > MAX_BYTES) return setError(errorText("too_large"));
    setProgress(0);
    const started = await send("POST", `/api/uploads/recordings?lead=${encodeURIComponent(leadId)}`, JSON.stringify({ name: chosen.name, size: chosen.size, type: chosen.type }), () => {});
    if (!started.ok || !started.id || !started.chunkBytes) {
      setProgress(null);
      return setError(errorText(started.ok ? "invalid" : started.error));
    }
    let offset = 0;
    let retried = false;
    while (offset < chosen.size) {
      const end = Math.min(offset + started.chunkBytes, chosen.size);
      const from = offset;
      const part = await send("PUT", `/api/uploads/recordings/${started.id}?offset=${from}`, chosen.slice(from, end), (loaded) => setProgress((from + loaded) / chosen.size));
      if (part.ok && part.received !== undefined) {
        offset = part.received;
        retried = false;
        continue;
      }
      if (!part.ok && ["network", "upload_interrupted"].includes(part.error) && !retried) {
        retried = true;
        continue;
      }
      setProgress(null);
      return setError(errorText(part.ok ? "invalid" : part.error));
    }
    setProgress(null);
    setFile(null);
    if (input.current) input.current.value = "";
    toast({ title: t("uploaded") });
    router.refresh();
  }

  const busy = progress !== null;
  const stages = useRecordingStages();
  const megabytes = (bytes: number) => format.number(bytes / 1024 ** 2, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (file) void upload(file);
      }}
    >
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor="recording-file">{t("file")}</Label>
        <div className="flex min-w-0 items-center gap-3">
          <input
            ref={input}
            id="recording-file"
            type="file"
            accept="audio/*,video/*"
            required
            disabled={busy}
            aria-describedby="recording-file-help"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(undefined);
            }}
            className="peer sr-only"
          />
          {/* Pointer only: the input above takes the keyboard focus, and its ring is drawn here. */}
          <Button
            type="button"
            variant="secondary"
            tabIndex={-1}
            aria-hidden="true"
            disabled={busy}
            onClick={() => input.current?.click()}
            className="peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-focus-visible:outline-solid"
          >
            {t("choose")}
          </Button>
          <span className={file ? "min-w-0 truncate text-sm" : "min-w-0 truncate text-sm text-muted-foreground"}>{file ? file.name : t("noFile")}</span>
        </div>
        <p id="recording-file-help" className="text-xs text-muted-foreground">
          {t("fileHelp")}
        </p>
      </div>
      {/* Bytes sent of the file's size: a real denominator, so the water rises to it (in hundredths). */}
      {file && (
        <TideProgress
          active={progress !== null}
          label={t("progress.uploading")}
          figure={t("progress.uploadingFigure", { sent: megabytes((progress ?? 0) * file.size), size: megabytes(file.size) })}
          value={Math.round((progress ?? 0) * 100)}
          of={100}
          stages={stages}
          current="upload"
          expect={t("progress.uploadExpect")}
          className="max-w-md"
        />
      )}
      <div>
        <Button type="submit" pending={busy} disabled={!file}>
          {t("upload")}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

/** Copies a recording's transcript to the clipboard; the label says when it is done, or that it failed. */
export function CopyTranscript({ text }: { text: string }) {
  const t = useTranslations("common");
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch {
          toast({ title: t("copyFailed"), variant: "error" });
        }
      }}
    >
      {copied ? t("copied") : t("copy")}
    </Button>
  );
}

/** Retry (after a passing failure) and Delete (after a confirmation) for one recording. */
export function RecordingActions({ id, retry }: { id: string; retry: "transcribe" | "summarize" | null }) {
  const t = useTranslations(NS);
  const errorText = useErrorText(NS);
  const toast = useToast();
  const [pending, startTransition] = useLongTask();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {retry && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          pending={pending}
          onClick={() =>
            startTransition(async () => {
              const result = await retryRecordingAction(id);
              toast(result.ok ? { title: t("retried") } : { title: errorText(result.error), variant: "error" });
            })
          }
        >
          {retry === "summarize" ? t("retrySummary") : t("retry")}
        </Button>
      )}
      <ConfirmRemove
        label={t("delete")}
        title={t("deleteTitle")}
        body={t("deleteBody")}
        confirm={t("delete")}
        disabled={pending}
        onConfirm={async () => {
          const result = await deleteRecordingAction(id);
          if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
          toast({ title: t("deleted") });
        }}
      />
    </div>
  );
}
