"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatView, Turn } from "@/lib/campaign-chat/view";

const BUSY_MS = 500;
// Somebody else may ask in the same conversation.
const IDLE_MS = 10_000;
const ANSWER_MS = 5_000;
/** So many questions in a row without an answer, and nobody knows any more whether the AI still writes. */
const UNANSWERED = 5;

export const isActive = (turn: Turn | undefined) => turn?.state === "waiting" || turn?.state === "writing";

/**
 * A conversation about a campaign while the panel is open, asked for again twice a second while an answer is written.
 * `known` is what the server said last, `turns` those of this conversation (null: not read yet). `lost`: the server does
 * not answer, so what is shown of an answer being written may be long over. `load` reads at once. `level`: the first
 * reading after the panel opened or the tab came back, whose text stands at once instead of flowing in.
 */
export function useChat(campaignId: string, chatId: string | null, open: boolean) {
  const router = useRouter();
  const [read, setRead] = useState<{ chatId: string; view: ChatView; level: boolean } | null>(null);
  const [lost, setLost] = useState(false);
  const missed = useRef(0);
  const newest = useRef(0);
  const away = useRef(true);
  const shown = useRef(chatId);
  useEffect(() => {
    shown.current = chatId;
  }, [chatId]);
  const turns = read && read.chatId === chatId ? read.view.turns : null;
  const last = turns?.at(-1);
  const busy = isActive(last);
  // What a stopped answer cost is known a moment later.
  const soon = busy || last?.costUsd === null;

  const load = useCallback(async (): Promise<ChatView | null> => {
    if (!chatId) return null;
    // A late read of a conversation that was left counts for nothing, and holds up none of the one shown now.
    const asked = shown.current === chatId ? ++newest.current : 0;
    const response = await fetch(`/api/campaigns/${campaignId}/chat?chat=${chatId}`, { signal: AbortSignal.timeout(ANSWER_MS) }).catch(() => null);
    const view = response?.ok ? ((await response.json().catch(() => null)) as ChatView | null) : null;
    // Something was asked for or changed since: this answer is from before it.
    if (asked !== newest.current) return view;
    // The campaign is gone: the page says so.
    if (response?.status === 404) router.refresh();
    missed.current = view ? 0 : missed.current + 1;
    setLost(missed.current >= UNANSWERED);
    if (view) {
      setRead({ chatId, view, level: away.current });
      away.current = false;
    }
    return view;
  }, [campaignId, chatId, router]);

  useEffect(() => {
    if (!open) {
      away.current = true;
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const turn = async () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") {
        away.current = true;
        return;
      }
      await load();
      clearTimeout(timer);
      if (!stopped) timer = setTimeout(turn, soon ? BUSY_MS : IDLE_MS);
    };
    void turn();
    document.addEventListener("visibilitychange", turn);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", turn);
    };
  }, [open, soon, load]);

  return { known: read?.view ?? null, turns, busy, level: read?.level ?? false, lost, load };
}
