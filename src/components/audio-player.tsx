"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

/** Seconds as a clock: 0:42, 9:47, 1:02:03. */
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const hms = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return (hms[0] ? hms : hms.slice(1)).map((n, i) => (i ? String(n).padStart(2, "0") : String(n))).join(":");
}

/** Seconds as screen readers say them: "2 min 13 s", "45 s", "1 h 2 min 3 s". */
export function spoken(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const parts = [
    [Math.floor(s / 3600), "h"],
    [Math.floor((s % 3600) / 60), "min"],
    [s % 60, "s"],
  ] as const;
  const shown = parts.filter(([n]) => n > 0);
  return (shown.length ? shown : [parts[2]]).map(([n, u]) => `${n} ${u}`).join(" ");
}

const RATES = [1, 1.25, 1.5, 2] as const;
// Speakers in the chart hues, in order; more than four repeat.
const SPEAKER = ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4"];

type Segment = { start: number; end: number; speaker: number | null };

/**
 * AudioPlayer (DESIGN.md v3): a call recording's own player in place of the browser's. Play/pause (40 px, 44 on touch),
 * the time as a clock, a seekable rail with the speakers' turns behind it (played part full, the rest at 40 %), speed
 * 1–2× and mute. The rail is a native range, so arrows, Page Up/Down, Home and End seek, and screen readers hear
 * "2 min 13 s of 9 min 47 s". The `<audio>` keeps `id`, so a SeekButton can start it from a transcript line. A length
 * the file does not state (Opus or WebM before it is read through) uses `durationS`, else shows "—".
 */
export function AudioPlayer({ id, src, label, durationS, segments }: { id: string; src: string; label: string; durationS?: number | null; segments?: Segment[] | null }) {
  const t = useTranslations("player");
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [known, setKnown] = useState<number | null>(null);
  const [rate, setRate] = useState<(typeof RATES)[number]>(1);
  const [muted, setMuted] = useState(false);
  const [failed, setFailed] = useState(false);
  const total = known ?? (durationS && durationS > 0 ? durationS : null);
  const played = total ? Math.min(100, (at / total) * 100) : 0;

  const read = (a: HTMLAudioElement) => {
    if (Number.isFinite(a.duration) && a.duration > 0) setKnown(a.duration);
  };
  // Metadata or an error can arrive before hydration, when no handler listens yet: read the element once mounted.
  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    if (a.error) setFailed(true);
    else if (Number.isFinite(a.duration) && a.duration > 0) setKnown(a.duration);
  }, []);
  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (a.paused) a.play().catch(() => setFailed(true));
    else a.pause();
  };
  const nextRate = () => {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  const turns = (className?: string) =>
    segments?.length && total ? (
      segments.map((s, i) => (
        <span
          key={i}
          className={cn("absolute inset-y-0", s.speaker ? SPEAKER[(s.speaker - 1) % SPEAKER.length] : "bg-muted-foreground", className)}
          style={{ left: `${(s.start / total) * 100}%`, width: `${(Math.max(0, s.end - s.start) / total) * 100}%` }}
        />
      ))
    ) : (
      <span className={cn("absolute inset-0 bg-foreground", className)} />
    );

  return (
    <div className="grid gap-2">
      <audio
        ref={audio}
        id={id}
        src={src}
        preload="metadata"
        className="hidden"
        onLoadedMetadata={(e) => read(e.currentTarget)}
        onDurationChange={(e) => read(e.currentTarget)}
        onTimeUpdate={(e) => setAt(e.currentTarget.currentTime)}
        onPlay={() => {
          setPlaying(true);
          setFailed(false);
        }}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => setFailed(true)}
      />
      <div className="flex min-w-0 items-center gap-3">
        <Button type="button" variant="secondary" size="icon-lg" className="shrink-0" onClick={toggle} aria-label={playing ? t("pause", { name: label }) : t("play", { name: label })}>
          {playing ? <Pause aria-hidden /> : <Play aria-hidden />}
        </Button>
        <div className="relative h-11 min-w-0 flex-1">
          {/* The rail: speakers' turns, the played part full, the rest at 40 %. Decoration; the range below carries the value. */}
          <div aria-hidden className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden bg-muted">
            <div className="absolute inset-0 opacity-40">{turns()}</div>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - played}% 0 0)` }}>
              {turns()}
            </div>
          </div>
          <input
            type="range"
            aria-label={t("position", { name: label })}
            aria-valuetext={total ? t("valueText", { at: spoken(at), total: spoken(total) }) : spoken(at)}
            min={0}
            max={total ?? 0}
            step={1}
            value={Math.min(at, total ?? 0)}
            disabled={!total}
            onChange={(e) => {
              const next = Number(e.currentTarget.value);
              setAt(next);
              if (audio.current) audio.current.currentTime = next;
            }}
            className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default [&::-moz-range-thumb]:size-3.5 [&::-moz-range-thumb]:rounded-none [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-foreground [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-foreground disabled:[&::-webkit-slider-thumb]:opacity-0"
          />
        </div>
        <p className="shrink-0 text-xs text-text-secondary tabular-nums">
          {clock(at)} / {total ? clock(total) : "—"}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-[3.25rem]">
        <Button type="button" variant="ghost" size="sm" className="tabular-nums" onClick={nextRate} aria-label={t("rate", { rate: String(rate) })}>
          {rate}×
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-pressed={muted}
          aria-label={t("mute")}
          onClick={() => {
            setMuted(!muted);
            if (audio.current) audio.current.muted = !muted;
          }}
        >
          {muted ? <VolumeX aria-hidden /> : <Volume2 aria-hidden />}
        </Button>
        {/* Always mounted, so screen readers announce the text when it appears. */}
        <p role="status" className="text-sm text-destructive empty:hidden">
          {failed ? t("error") : ""}
        </p>
      </div>
    </div>
  );
}

/** A transcript line's start: plays the player `target` from `at` seconds. Its name starts with the visible text (label in name). */
export function SeekButton({ target, at, children }: { target: string; at: number; children?: ReactNode }) {
  const t = useTranslations("player");
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="tabular-nums text-text-secondary"
      onClick={() => {
        const a = document.getElementById(target);
        if (!(a instanceof HTMLAudioElement)) return;
        a.currentTime = at;
        void a.play().catch(() => undefined);
      }}
    >
      {children ?? clock(at)}
      <span className="sr-only">, {t("seekTo", { time: spoken(at) })}</span>
    </Button>
  );
}
