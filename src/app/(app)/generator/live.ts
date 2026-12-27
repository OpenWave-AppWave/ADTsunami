"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RunView, Writing } from "@/lib/ad-generator/writing";

const BUSY_MS = 1_000;
// Somebody else may start something, or change what is kept.
const IDLE_MS = 10_000;
const PAUSE_MS = 1_000;
/** So many questions in a row without an answer, and nobody knows any more whether the AI still writes. */
const UNANSWERED = 5;
const ANSWER_MS = 5_000;

export const isActive = (run: RunView | null | undefined): run is RunView & { state: "waiting" | "writing" } => run?.state === "waiting" || run?.state === "writing";

/**
 * Something the server keeps that changes under the page, asked for again every second while it is `busy`, else now and
 * then. `change` runs what this page changes itself: answers from before it are out of date. `lost`: the server does not
 * answer (no connection, signed out), so what is shown of a run may be long over.
 */
export function useLive<T>(url: string | undefined, initial: T | null, isBusy: (now: T | null) => boolean) {
  const router = useRouter();
  const [now, setNow] = useState(initial);
  const [round, setRound] = useState(0);
  const [lost, setLost] = useState(false);
  const missed = useRef(0);
  const changes = useRef(0);
  const busy = isBusy(now);

  useEffect(() => {
    if (!url) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const ask = async () => {
      const asked = changes.current;
      const response = await fetch(url, { signal: AbortSignal.timeout(ANSWER_MS) }).catch(() => null);
      // Deleted: the page says so.
      if (!stopped && response?.status === 404) return router.refresh();
      const answer = response?.ok ? ((await response.json().catch(() => null)) as T | null) : null;
      if (stopped) return;
      missed.current = answer ? 0 : missed.current + 1;
      setLost(missed.current >= UNANSWERED);
      if (answer && asked === changes.current) setNow(answer);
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
  }, [url, busy, round, router]);

  const change = useCallback(async <R>(work: () => Promise<R>): Promise<R> => {
    changes.current += 1;
    try {
      return await work();
    } finally {
      changes.current += 1;
    }
  }, []);
  return { now, lost, setNow, change, askNow: useCallback(() => setRound((n) => n + 1), []) };
}

const isWriting = (writing: Writing | null) => [writing?.details, writing?.texts].some((run) => run && !run.settled);
/** What the AI writes for an ad and what is kept of its first steps. */
export function useWriting(id: string | undefined, initial: Writing | null) {
  const { now, setNow, ...live } = useLive(id && `/api/generator/briefs/${id}/writing`, initial, isWriting);
  return { ...live, writing: now, setWriting: setNow };
}

/** Whether a save ended without the server's answer: what it carried may be kept all the same. */
export const unanswered = (result: { ok: boolean; error?: string }) => !result.ok && (result.error === "network" || Boolean(result.error?.startsWith("http_")));

/** How saving went; `short`: not enough to keep yet. */
export type Saved = "saved" | "failed" | "conflict" | "short";
export type SaveState = Saved | "saving" | null;

/**
 * Keeps what a member types by itself: `later` after a pause, `flush` at once, also when the page is left. One save runs
 * at a time, except when the page is being closed: the answer to the one on its way may never come, so the newest words
 * go at once (`leaving`). What could not be saved is tried again with the next change.
 */
export function useAutosave(save: (leaving: boolean) => Promise<Saved>) {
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
      .then(() => latest.current(false))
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
      if (!q.running || !q.unsaved) return void flush();
      clearTimeout(q.timer);
      q.unsaved = false;
      void latest.current(true).then((saved) => {
        if (saved !== "saved") q.unsaved = true;
      });
    };
    const hide = () => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      // The step that opened meanwhile was rendered without it.
      if (q.unsaved || q.running) void flush().then((saved) => saved === "saved" && router.refresh());
    };
  }, [flush, router]);
  return { state, later, flush, drop };
}
