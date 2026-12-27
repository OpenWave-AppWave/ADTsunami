"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { clock } from "@/components/audio-player";
import { FormMessage } from "@/components/form-message";
import { TideProgress } from "@/components/tide-progress";
import { Button } from "@/components/ui/button";
import { Radio } from "@/components/ui/checkbox";
import { ProgressWave } from "@/components/wave-mark";
import { MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS, type OwnVideo, VIDEO_TYPES } from "@/lib/ad-generator/constants";
import { useErrorText } from "@/lib/error-text";
import { uploadInParts } from "@/lib/upload-parts";

const CHECK_EVERY_MS = 2000;
const NS = "videoUpload";

/** The videos of a page with the ones uploaded since, each as it stands now: one that is being checked is asked for until it is ready or refused. */
export function useOwnVideos(initial: OwnVideo[]) {
  const [seen, setSeen] = useState<Record<string, OwnVideo>>({});
  const [gone, setGone] = useState<string[]>([]);
  const known = new Set(initial.map((v) => v.id));
  const videos = [...Object.values(seen).filter((v) => !known.has(v.id)).reverse(), ...initial.map((v) => seen[v.id] ?? v)].filter((v) => !gone.includes(v.id));
  const waiting = videos.filter((v) => v.status === "checking").map((v) => v.id).join(",");

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    // One round at a time: the next starts after the previous answered.
    const poll = async () => {
      for (const id of waiting.split(",")) {
        const response = await fetch(`/api/generator/videos/${id}/status`).catch(() => null);
        if (stopped) return;
        if (response?.status === 404) setGone((ids) => [...ids, id]);
        const state = response?.ok ? ((await response.json().catch(() => null)) as OwnVideo | null) : null;
        if (state && state.status !== "checking") setSeen((all) => ({ ...all, [id]: state }));
      }
      if (!stopped) timer = setTimeout(poll, CHECK_EVERY_MS);
    };
    timer = setTimeout(poll, CHECK_EVERY_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting]);

  const add = (id: string) => setSeen((all) => ({ ...all, [id]: { id, status: "checking", error: null, durationMs: null, coverId: null } }));
  return {
    videos,
    add,
    /** What came of it is seen by asking how it stands, as after an upload. */
    retry: async (id: string) => {
      await fetch(`/api/uploads/videos/${id}`, { method: "POST" }).catch(() => null);
      add(id);
    },
    remove: async (id: string) => {
      setGone((ids) => [...ids, id]);
      await fetch(`/api/uploads/videos/${id}`, { method: "DELETE" }).catch(() => null);
    },
  };
}

/** Uploads a member's own video for an ad (feature 022) in parts, with its progress and a way to stop; `briefId`: the new ad it is for, or what makes it first (null: it could not). */
export function VideoUpload({ briefId, onUploaded }: { briefId?: string | (() => Promise<string | null>); onUploaded: (id: string) => void }) {
  const t = useTranslations(NS);
  const errorText = useErrorText(NS);
  const format = useFormatter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState<{ size: number; share: number; stop: AbortController } | null>(null);
  const megabytes = (bytes: number) => format.number(bytes / 1024 ** 2, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 });

  const upload = async (file: File) => {
    setError(null);
    if (file.size > MAX_VIDEO_BYTES) return setError(errorText("video_too_large"));
    const brief = typeof briefId === "function" ? await briefId() : briefId;
    if (brief === null) return;
    const stop = new AbortController();
    const at = { size: file.size, stop };
    setSending({ ...at, share: 0 });
    const query = new URLSearchParams({ size: String(file.size), type: file.type, ...(brief && { brief }) });
    const sent = await uploadInParts(file, { open: { url: `/api/uploads/videos?${query}`, body: null }, parts: "/api/uploads/videos", onProgress: (share) => setSending({ ...at, share }), signal: stop.signal });
    setSending(null);
    if (sent.ok) return onUploaded(sent.id);
    // What arrived of it goes at once; what cannot be told now goes within a few hours.
    if (sent.id) void fetch(`/api/uploads/videos/${sent.id}`, { method: "DELETE" }).catch(() => null);
    if (sent.error !== "cancelled") setError(errorText(sent.error));
  };

  return (
    <div className="grid w-full justify-items-start gap-1.5">
      <input
        ref={input}
        type="file"
        accept={VIDEO_TYPES.join(",")}
        hidden
        aria-label={t("choose")}
        onChange={(e) => {
          const file = e.target.files?.[0];
          // The same file can be chosen again after an error.
          e.target.value = "";
          if (file) void upload(file);
        }}
      />
      {sending === null ? (
        <Button type="button" variant="secondary" aria-describedby={`${id}-help`} onClick={() => input.current?.click()}>
          {t("choose")}
        </Button>
      ) : (
        <Button type="button" variant="secondary" onClick={() => sending.stop.abort()}>
          {t("cancel")}
        </Button>
      )}
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t("help", { size: MAX_VIDEO_BYTES / 1024 ** 2, minutes: MAX_VIDEO_SECONDS / 60 })}
      </p>
      <TideProgress
        active={sending !== null}
        label={t("sending")}
        figure={sending && t("figure", { sent: megabytes(sending.share * sending.size), size: megabytes(sending.size) })}
        value={Math.round((sending?.share ?? 0) * 100)}
        of={100}
        expect={t("sendingExpect")}
        className="w-full max-w-md"
      />
      <FormMessage error={error} />
    </div>
  );
}

/** One own video in a grid of choices: its player and the radio when it is ready, else what happens with it or why it was refused. */
export function VideoCell({ video, name, group, checked, onChoose, onRetry, onRemove }: { video: OwnVideo; name: string; group: string; checked: boolean; onChoose: () => void; onRetry: () => void; onRemove: () => void }) {
  const t = useTranslations(NS);
  const errorText = useErrorText(NS);
  if (video.status !== "ready") {
    return (
      <div className="grid aspect-square place-content-center justify-items-center gap-2 bg-muted p-3 text-center text-xs text-text-secondary">
        {video.status === "refused" ? (
          <>
            <span className="text-destructive">{errorText(video.error ?? "generic")}</span>
            <span>{t("kept")}</span>
            {video.error === "video_failed" && (
              <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
                {t("retry")}
                <span className="sr-only">: {name}</span>
              </Button>
            )}
            <Button type="button" variant="secondary" size="sm" onClick={onRemove}>
              {t("remove")}
              <span className="sr-only">: {name}</span>
            </Button>
          </>
        ) : (
          <>
            <ProgressWave />
            <span role="status">{t("checking")}</span>
          </>
        )}
      </div>
    );
  }
  const length = clock((video.durationMs ?? 0) / 1000);
  return (
    <div className="grid content-start gap-1.5 p-1.5 text-xs transition-colors duration-150 has-[:checked]:bg-foreground has-[:checked]:text-background [&:not(:has(:checked))]:hover:bg-accent">
      <video src={`/api/generator/videos/${video.id}`} poster={`/api/generator/images/${video.coverId}`} controls playsInline preload="none" aria-label={t("player", { name })} className="aspect-square w-full bg-black object-contain" />
      <label className="flex min-h-6 cursor-pointer items-center gap-1.5">
        {/* A click on the one that is marked already is no change, but a choice. */}
        <Radio name={group} checked={checked} onChange={onChoose} onClick={onChoose} />
        <span className="min-w-0 truncate">{name}</span>
        <span className="tabular-nums">{length}</span>
      </label>
    </div>
  );
}
