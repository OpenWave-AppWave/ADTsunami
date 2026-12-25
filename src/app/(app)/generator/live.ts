"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunView, Writing } from "@/lib/ad-generator/writing";

const BUSY_MS = 1_000;
// Somebody else may start something, or change what is kept.
const IDLE_MS = 10_000;
const PAUSE_MS = 1_000;

export const isActive = (run: RunView | null | undefined): run is RunView & { state: "waiting" | "writing" } => run?.state === "waiting" || run?.state === "writing";

/**
 * What the AI writes for an ad and what is kept of its first steps, asked for again every second while something is
 * written, else now and then. `change` runs what this page changes itself: answers from before it are out of date.
 */
export function useWriting(id: string | undefined, initial: Writing | null) {
  const router = useRouter();
  const [writing, setWriting] = useState(initial);
  const [round, setRound] = useState(0);
  const changes = useRef(0);
  const busy = [writing?.details, writing?.texts].some((run) => run && !run.settled);

  useEffect(() => {
    if (!id) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const asked = changes.current;
      const response = await fetch(`/api/generator/briefs/${id}/writing`).catch(() => null);
      // Deleted: the page says so.
      if (!stopped && response?.status === 404) return router.refresh();
      const now = response?.ok ? ((await response.json().catch(() => null)) as Writing | null) : null;
      if (stopped) return;
      if (now && asked === changes.current) setWriting(now);
      timer = setTimeout(turn, busy ? BUSY_MS : IDLE_MS);
    };
    const turn = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void ask();
    };
    turn();
    document.addEventListener("visibilitychange", turn);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", turn);
    };
  }, [id, busy, round, router]);

  const change = useCallback(async <T>(work: () => Promise<T>): Promise<T> => {
    changes.current += 1;
    try {
      return await work();
    } finally {
      changes.current += 1;
    }
  }, []);
  return { writing, setWriting, change, askNow: useCallback(() => setRound((n) => n + 1), []) };
}

/** How saving went; `short`: not enough to keep yet. */
export type Saved = "saved" | "failed" | "conflict" | "short";
export type SaveState = Saved | "saving" | null;

/**
 * Keeps what a member types by itself: `later` after a pause, `flush` at once, also when the page is left. One save runs
 * at a time. What could not be saved is tried again with the next change.
 */
export function useAutosave(save: () => Promise<Saved>) {
  const router = useRouter();
  const [state, setState] = useState<SaveState>(null);
  const latest = useRef(save);
  const queue = useRef<{ unsaved: boolean; running: number; timer?: ReturnType<typeof setTimeout>; tail: Promise<Saved> }>({ unsaved: false, running: 0, tail: Promise.resolve("saved") });
  useEffect(() => {
    latest.current = save;
  });

  const flush = useCallback((): Promise<Saved> => {
    const q = queue.current;
    clearTimeout(q.timer);
    if (!q.unsaved) return q.tail;
    q.unsaved = false;
    q.running += 1;
    q.tail = q.tail
      .then(() => latest.current())
      .then((saved) => {
        q.running -= 1;
        if (saved !== "saved") q.unsaved = true;
        setState(saved === "saved" && q.unsaved ? "saving" : saved);
        return saved;
      });
    return q.tail;
  }, []);
  const later = useCallback(() => {
    const q = queue.current;
    q.unsaved = true;
    setState("saving");
    clearTimeout(q.timer);
    q.timer = setTimeout(flush, PAUSE_MS);
  }, [flush]);
  /** Nothing is waiting to be saved any more. */
  const drop = useCallback(() => {
    clearTimeout(queue.current.timer);
    queue.current.unsaved = false;
    setState(null);
  }, []);

  useEffect(() => {
    const q = queue.current;
    const leave = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("pagehide", flush);
      // The step that opened meanwhile was rendered without it.
      if (q.unsaved || q.running) void flush().then((saved) => saved === "saved" && router.refresh());
    };
  }, [flush, router]);
  return { state, later, flush, drop };
}
