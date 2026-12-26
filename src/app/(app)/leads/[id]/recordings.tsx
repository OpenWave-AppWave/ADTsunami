import { ChevronDown } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AudioPlayer, SeekButton } from "@/components/audio-player";
import { AutoRefresh } from "@/components/auto-refresh";
import { TideProgress } from "@/components/tide-progress";
import { Badge } from "@/components/ui/badge";
import type { RecordingState } from "@/lib/connect/recordings";
import type { RecordingSegment } from "@/db/schema";
import { errorText } from "@/lib/error-text";
import { FINAL_ERRORS, type RecordingView } from "@/lib/recordings";
import { SendRecording } from "../send-leads";
import { CopyTranscript, RecordingActions, RecordingUpload } from "./recording-controls";

const NS = "leads.detail.recordings";

/** Pieces of a transcript, and turns on the player's rail, shown at once; a call of an hour has some 500 turns. */
const SHOWN = 500;

/** Consecutive segments of one speaker as one block. */
function speakerBlocks(segments: RecordingSegment[]) {
  const blocks: { speaker: number | null; start: number; text: string }[] = [];
  for (const s of segments) {
    const last = blocks.at(-1);
    if (last && last.speaker === s.speaker) last.text += ` ${s.text}`;
    else blocks.push({ speaker: s.speaker, start: s.start, text: s.text });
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
 * agreements and next steps, and the transcript by speaker, each line able to start the player there. Refreshes while
 * one is being transcribed. Each recording is a work unit on the card level, starting with its file name.
 */
export async function Recordings({ leadId, recordings, configured, erased, remote, whole }: { leadId: string; recordings: RecordingView[]; configured: boolean; erased: boolean; /** Where each stands with Hydrophone; null when the lead is not there. */ remote: Map<string, RecordingState> | null; /** The recording whose whole transcript is asked for. */ whole: string | null }) {
  const [t, root, format] = await Promise.all([getTranslations(NS), getTranslations(), getFormatter()]);
  const reason = (code: string) => errorText(root, code, NS);
  const stages = (["upload", "transcribe", "done"] as const).map((key) => ({ key, label: t(`progress.stages.${key}`) }));
  const working = recordings.some((r) => r.status === "uploaded" || r.status === "processing");
  const going = [...(remote?.values() ?? [])].some((s) => s.state === "sending" || s.state === "fetching");
  return (
    <div className="grid gap-8">
      {(working || going) && <AutoRefresh everyMs={5000} />}
      {erased ? null : configured ? (
        <div className="surface-panel p-4">
          <RecordingUpload leadId={leadId} />
        </div>
      ) : (
        <p className="max-w-prose text-sm text-text-secondary">
          {t.rich("noKey", { link: (chunks) => <Link href="/integrations#openrouter" className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">{chunks}</Link> })}
        </p>
      )}
      {recordings.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("empty")}</p>
      ) : (
        <ul className="grid gap-8">
          {recordings.map((r) => {
            const final = r.error !== null && (FINAL_ERRORS as readonly string[]).includes(r.error);
            const playable = r.status !== "uploading" && r.error !== "not_media";
            const video = r.mime.startsWith("video/");
            const speakers = r.segments?.some((s) => s.speaker !== null) ? speakerBlocks(r.segments) : null;
            const paragraphs = speakers ? [] : (r.segments?.map((s) => s.text) ?? r.transcript?.split(/\n\s*\n/) ?? []);
            const parts = speakers?.length ?? paragraphs.length;
            const shown = whole === r.id ? parts : SHOWN;
            const retry = r.status === "failed" && !final ? "transcribe" : r.status === "done" && !r.summary && r.error ? "summarize" : null;
            const size =
              r.sizeBytes < 1024 ** 2
                ? format.number(Math.max(1, Math.round(r.sizeBytes / 1024)), { style: "unit", unit: "kilobyte" })
                : format.number(r.sizeBytes / 1024 ** 2, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });
            const there = remote?.get(r.id);
            return (
              <li key={r.id} className="surface-panel grid min-w-0 gap-4 p-4 @2xl/main:p-5" aria-labelledby={`recording-${r.id}`}>
                <div className="grid min-w-0 gap-1">
                  {/* The whole name, wrapped: a truncated file name would need a tooltip to be read. */}
                  <h3 id={`recording-${r.id}`} className="text-sm font-medium [overflow-wrap:anywhere]">
                    {r.fileName}
                  </h3>
                  <p className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
                    <span>{t("addedBy", { name: r.createdBy ?? t("formerMember"), date: format.dateTime(r.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</span>
                    {r.durationMs !== null && <span>{clock(r.durationMs)}</span>}
                    <span>{size}</span>
                  </p>
                </div>

                {playable &&
                  (video ? (
                    <video controls preload="metadata" className="max-h-80 w-full bg-black" src={`/api/recordings/${r.id}/media`}>
                      {speakers && <track kind="captions" src={`/api/recordings/${r.id}/captions`} label={t("captions")} default />}
                    </video>
                  ) : (
                    // The transcript below is the text alternative.
                    <AudioPlayer id={`recording-audio-${r.id}`} src={`/api/recordings/${r.id}/media`} label={r.fileName} durationS={r.durationMs === null ? null : r.durationMs / 1000} segments={r.segments && r.segments.length > SHOWN ? null : r.segments} />
                  ))}

                {/* Server-side work with no denominator: the swell and the stage in words; the page refreshes itself. */}
                {(r.status === "uploaded" || r.status === "processing") && (
                  <TideProgress label={t(r.status === "uploaded" ? "progress.queued" : "progress.processing")} stages={stages} current="transcribe" expect={t("progress.workExpect")} className="max-w-md" />
                )}
                {r.status === "uploading" && <p className="text-sm text-text-secondary">{t("status.uploading")}</p>}
                {r.status === "failed" && r.error && <p className="text-sm text-destructive">{t("status.failed", { reason: reason(r.error) })}</p>}
                {r.kept && <p className="text-sm text-text-secondary">{t("status.kept", { size })}</p>}

                {r.summary && (
                  <div className="grid gap-4 text-sm">
                    <div className="grid gap-1.5">
                      <h4 className="text-xs text-muted-foreground">{t("summary")}</h4>
                      <p className="max-w-prose whitespace-pre-wrap [overflow-wrap:anywhere]">{r.summary.summary}</p>
                    </div>
                    {([
                      ["agreements", r.summary.agreements],
                      ["nextSteps", r.summary.nextSteps],
                    ] as const).map(([key, items]) =>
                      items.length ? (
                        <div key={key} className="grid gap-1.5">
                          <h5 className="text-xs text-muted-foreground">{t(key)}</h5>
                          {/* Square bullets: the system's legend mark, not a round dot. */}
                          <ul className="grid max-w-prose list-[square] gap-1 pl-4 marker:text-muted-foreground [overflow-wrap:anywhere]">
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
                  <details className="group/transcript text-sm">
                    <summary className="flex w-fit cursor-pointer list-none items-center gap-1 font-medium underline-offset-4 hover:underline [&::-webkit-details-marker]:hidden">
                      {t("transcript")}
                      <ChevronDown aria-hidden className="size-4 text-muted-foreground group-open/transcript:rotate-180" />
                    </summary>
                    <div className="mt-3 grid gap-4">
                      {r.transcript.trim() ? (
                        <>
                          <div className="w-fit">
                            <CopyTranscript text={speakers ? speakers.map((b) => `${b.speaker ? t("speaker", { n: b.speaker }) : "—"}: ${b.text}`).join("\n\n") : r.transcript} />
                          </div>
                          {speakers ? (
                            <dl className="grid max-w-prose gap-4">
                              {speakers.slice(0, shown).map((b, i) => (
                                <div key={i} className="grid gap-0.5">
                                  <dt className="flex items-center gap-2 text-xs font-medium text-text-secondary">
                                    <span>{b.speaker ? t("speaker", { n: b.speaker }) : "—"}</span>
                                    {playable && !video && <SeekButton target={`recording-audio-${r.id}`} at={b.start} />}
                                  </dt>
                                  <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{b.text}</dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <div className="grid max-w-prose gap-3">
                              {paragraphs.slice(0, shown).map((p, i) => (
                                <p key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                                  {p}
                                </p>
                              ))}
                            </div>
                          )}
                          {parts > shown && (
                            <Link href={`?transcript=${r.id}`} scroll={false} className="w-fit font-medium underline underline-offset-4">
                              {t("transcriptRest", { count: parts - shown })}
                            </Link>
                          )}
                        </>
                      ) : (
                        <p className="text-text-secondary">{t("noSpeech")}</p>
                      )}
                    </div>
                  </details>
                )}

                {remote && (r.status === "done" || r.status === "failed") && !final && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" aria-live="polite">
                    {there?.state === "stored" ? (
                      <>
                        <Badge variant="success">{root("leads.send.sent")}</Badge>
                        {there.url && (
                          <a href={there.url} target="_blank" rel="noopener noreferrer" className="text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                            {root("leads.send.openRecording")}
                          </a>
                        )}
                      </>
                    ) : there?.state === "sending" || there?.state === "fetching" ? (
                      <Badge variant="neutral">{root(there.state === "sending" ? "leads.send.sending" : "leads.send.fetching")}</Badge>
                    ) : (
                      <>
                        {there?.state === "failed" && (
                          <>
                            <Badge variant="warning">{root("leads.send.failed")}</Badge>
                            <span className="text-text-secondary">{errorText(root, there.error, "leads.send")}</span>
                          </>
                        )}
                        {!(there?.state === "failed" && there.forGood) && (
                          <SendRecording recording={{ id: r.id, fileName: r.fileName, sizeBytes: r.sizeBytes, durationMs: r.durationMs, transcript: r.transcript !== null, summary: r.summary !== null }} label={root(there ? "leads.send.again" : "leads.send.recordingOpen")} />
                        )}
                      </>
                    )}
                  </div>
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
