import { LoaderCircle } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AutoRefresh } from "@/components/auto-refresh";
import type { RecordingSegment } from "@/db/schema";
import { errorText } from "@/lib/error-text";
import { FINAL_ERRORS, type RecordingView } from "@/lib/recordings";
import { CopyTranscript, RecordingActions, RecordingUpload } from "./recording-controls";

const NS = "leads.detail.recordings";

/** Consecutive segments of one speaker as one block. */
function speakerBlocks(segments: RecordingSegment[]) {
  const blocks: { speaker: number | null; text: string }[] = [];
  for (const s of segments) {
    const last = blocks.at(-1);
    if (last && last.speaker === s.speaker) last.text += ` ${s.text}`;
    else blocks.push({ speaker: s.speaker, text: s.text });
  }
  return blocks;
}

const clock = (ms: number) => {
  const s = Math.round(ms / 1000);
  const hms = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return (hms[0] ? hms : hms.slice(1)).map((n, i) => (i ? String(n).padStart(2, "0") : String(n))).join(":");
};

/**
 * The lead's call recordings (feature 018): upload, then per recording the player, its state, the summary with
 * agreements and next steps, and the transcript by speaker. Refreshes while one is being transcribed.
 */
export async function Recordings({ leadId, recordings, configured, erased }: { leadId: string; recordings: RecordingView[]; configured: boolean; erased: boolean }) {
  const [t, root, format] = await Promise.all([getTranslations(NS), getTranslations(), getFormatter()]);
  const reason = (code: string) => errorText(root, code, NS);
  const working = recordings.some((r) => r.status === "uploaded" || r.status === "processing");
  return (
    <div className="grid gap-5">
      {working && <AutoRefresh everyMs={5000} />}
      {erased ? null : configured ? (
        <RecordingUpload leadId={leadId} />
      ) : (
        <p className="text-sm text-text-secondary">
          {t.rich("noKey", { link: (chunks) => <Link href="/integrations#openrouter" className="font-medium text-foreground underline underline-offset-2">{chunks}</Link> })}
        </p>
      )}
      {recordings.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ul className="grid gap-4">
          {recordings.map((r) => {
            const final = r.error !== null && (FINAL_ERRORS as readonly string[]).includes(r.error);
            const playable = r.status !== "uploading" && r.error !== "not_media";
            const video = r.mime.startsWith("video/");
            const speakers = r.segments?.some((s) => s.speaker !== null) ? speakerBlocks(r.segments) : null;
            const retry = r.status === "failed" && !final ? "transcribe" : r.status === "done" && !r.summary && r.error ? "summarize" : null;
            return (
              <li key={r.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-4" aria-labelledby={`recording-${r.id}`}>
                <div className="grid min-w-0 gap-0.5">
                  <h3 id={`recording-${r.id}`} className="truncate text-sm font-semibold" title={r.fileName}>
                    {r.fileName}
                  </h3>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {[
                      t("addedBy", { name: r.createdBy ?? t("formerMember"), date: format.dateTime(r.createdAt, { dateStyle: "medium", timeStyle: "short" }) }),
                      r.durationMs !== null && clock(r.durationMs),
                      r.sizeBytes < 1024 ** 2
                        ? format.number(Math.max(1, Math.round(r.sizeBytes / 1024)), { style: "unit", unit: "kilobyte" })
                        : format.number(r.sizeBytes / 1024 ** 2, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>

                {playable &&
                  (video ? (
                    <video controls preload="metadata" className="max-h-80 w-full rounded-md bg-black" src={`/api/recordings/${r.id}/media`}>
                      {speakers && <track kind="captions" src={`/api/recordings/${r.id}/captions`} label={t("captions")} default />}
                    </video>
                  ) : (
                    // The transcript below is the text alternative.
                    <audio controls preload="metadata" className="w-full" src={`/api/recordings/${r.id}/media`} aria-label={t("player", { name: r.fileName })} />
                  ))}

                {(r.status === "uploaded" || r.status === "processing") && (
                  <p role="status" className="flex items-center gap-2 text-sm text-text-secondary">
                    <LoaderCircle aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
                    {t(r.status === "uploaded" ? "status.uploaded" : "status.processing")}
                  </p>
                )}
                {r.status === "uploading" && <p className="text-sm text-text-secondary">{t("status.uploading")}</p>}
                {r.status === "failed" && r.error && <p className="text-sm text-destructive">{t("status.failed", { reason: reason(r.error) })}</p>}

                {r.summary && (
                  <div className="grid gap-3 rounded-md bg-muted/50 p-3 text-sm">
                    <h4 className="font-semibold">{t("summary")}</h4>
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{r.summary.summary}</p>
                    {([
                      ["agreements", r.summary.agreements],
                      ["nextSteps", r.summary.nextSteps],
                    ] as const).map(([key, items]) =>
                      items.length ? (
                        <div key={key} className="grid gap-1">
                          <h5 className="font-medium">{t(key)}</h5>
                          <ul className="grid list-disc gap-1 pl-5 [overflow-wrap:anywhere]">
                            {items.map((item, i) => (
                              <li key={i}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null,
                    )}
                  </div>
                )}
                {r.status === "done" && !r.summary && r.error && <p className="text-sm text-text-secondary">{t("noSummary", { reason: reason(r.error) })}</p>}

                {r.transcript !== null && (
                  <details className="group grid gap-2 text-sm">
                    <summary className="w-fit cursor-pointer font-medium underline-offset-2 hover:underline">{t("transcript")}</summary>
                    <div className="mt-2 grid gap-3">
                      {r.transcript.trim() ? (
                        <>
                          <div className="w-fit">
                            <CopyTranscript text={speakers ? speakers.map((b) => `${b.speaker ? t("speaker", { n: b.speaker }) : "—"}: ${b.text}`).join("\n\n") : r.transcript} />
                          </div>
                          {speakers ? (
                            <dl className="grid gap-3">
                              {speakers.map((b, i) => (
                                <div key={i} className="grid gap-0.5">
                                  <dt className="text-xs font-semibold text-text-secondary">{b.speaker ? t("speaker", { n: b.speaker }) : "—"}</dt>
                                  <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{b.text}</dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            (r.segments?.map((s) => s.text) ?? r.transcript.split(/\n\s*\n/)).map((p, i) => (
                              <p key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                                {p}
                              </p>
                            ))
                          )}
                        </>
                      ) : (
                        <p className="text-muted-foreground">{t("noSpeech")}</p>
                      )}
                    </div>
                  </details>
                )}

                <RecordingActions id={r.id} retry={erased ? null : retry} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
