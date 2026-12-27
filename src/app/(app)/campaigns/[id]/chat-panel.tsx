"use client";

import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ProgressWave } from "@/components/wave-mark";
import { ANSWER_CUT, CHAT_DAYS, CHAT_MODELS, type ChatModel, type ChatPeriod, type Conversation, DEFAULT_DAYS, MAX_QUESTION, type Suggestion, type Turn } from "@/lib/campaign-chat/view";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { useSendingKey } from "@/lib/use-sending-key";
import { ConfirmRemove } from "../../integrations/meta-form";
import { ChangeControls } from "../change-controls";
import { flowTo, wholeWords } from "./answer-flow";
import { AnswerText } from "./answer-text";
import { askCampaignAction, removeChatAction, stopAnswerAction } from "./chat-actions";
import { isActive, useChat } from "./use-chat";

// Keys of the texts: a dot in a model's name would be a path there.
const MODEL_TEXT = { "anthropic:claude@opus-5.6": "opus56", "anthropic:claude@opus-5.5": "opus55", "anthropic:claude@sonnet-5.5": "sonnet55" } as const satisfies Record<ChatModel, string>;
const STARTERS = ["works", "cost", "next"] as const;
/** The period of the page the panel was opened from. */
const PAGE = "page";

export type Range = { since: string; until: string };

/** With a mouse the field takes the focus; on a phone that would open the keyboard over the conversation. */
const hasMouse = () => matchMedia("(pointer: fine)").matches;
const unanswered = () => ({ ok: false as const, error: "network" });

function useWords() {
  const format = useFormatter();
  return {
    usd: (v: number) => format.number(v, { style: "currency", currency: "USD" }),
    time: (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" }),
    range: ({ since, until }: Range, year = true) => format.dateTimeRange(new Date(`${since}T12:00:00Z`), new Date(`${until}T12:00:00Z`), { day: "numeric", month: "short", ...(year && { year: "numeric" }), timeZone: "UTC" }),
  };
}

type ChatProps = { campaignId: string; name: string; /** The page's own, offered first. */ period?: Range };

/** "Ask AI" about one campaign (feature 033): the button and its panel. */
export function CampaignChat(props: ChatProps) {
  const t = useTranslations("campaignChat");
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button ref={setButton} type="button" variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t("open")}
      </Button>
      <ChatPanel {...props} open={open} onOpenChange={setOpen} opener={button} />
    </>
  );
}

/** The panel. Kept mounted while it is closed: what was typed, and the conversation, outlive it. The focus returns to `opener`. */
export function ChatPanel({ campaignId, name, period, open, onOpenChange, opener }: ChatProps & { open: boolean; onOpenChange: (open: boolean) => void; opener: HTMLElement | null }) {
  const t = useTranslations("campaignChat");
  const errorText = useErrorText("campaignChat");
  const words = useWords();
  const router = useRouter();
  const toast = useToast();
  const sending = useSendingKey();
  const field = useRef<HTMLTextAreaElement>(null);
  const [listed, setListed] = useState(false);
  const [chatId, setChatId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Null: nothing picked in this conversation.
  const [picked, setPicked] = useState<{ model: ChatModel | null; period: string | null }>({ model: null, period: null });
  // The question whose answer this panel waits or waited for: only that one is announced.
  const [awaited, setAwaited] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  const [stopping, startStopping] = useLongTask();
  const { known, turns, busy, level, lost, load } = useChat(campaignId, chatId, open);

  const last = turns?.at(-1);
  if (last && busy && awaited !== last.id) setAwaited(last.id);
  const model = picked.model ?? last?.model ?? CHAT_MODELS[0];
  const chosen = picked.period ?? (period ? PAGE : String(DEFAULT_DAYS));
  const question = draft.trim();
  const tooLong = question.length > MAX_QUESTION;
  // Until an answer is settled the ledger holds the most it may cost.
  const cost = last && last.costUsd !== null ? known?.conversations.find((c) => c.id === chatId)?.costUsd : undefined;
  const empty = turns?.length === 0;
  const remembered = `campaign-chat:${campaignId}`;

  /** Another conversation, or a new one: it starts with the usual model and period. The words in the field stay. */
  const go = (id: string = crypto.randomUUID()) => {
    // A reload comes back to the conversation.
    sessionStorage.setItem(remembered, id);
    setChatId(id);
    setPicked({ model: null, period: null });
    setError(null);
  };
  const focusField = () => hasMouse() && field.current?.focus();

  /**
   * Asks `asked`, or a failed question again, as it was asked. Pressed again, the same carries the same id, by which the
   * server knows the question. Nothing goes before the conversation is read: its model would be the usual one.
   */
  const send = (asked: string, failed?: Turn) => {
    if (pending || busy || !chatId || !turns || !known?.ready) return;
    const what = `${chatId} ${failed ? `again ${failed.id}` : asked}`;
    start(async () => {
      const id = sending.take(what);
      setError(null);
      const sent: ChatPeriod = failed ? failed.period : chosen === PAGE && period ? period : { days: Number(chosen) as (typeof CHAT_DAYS)[number] };
      const result = await askCampaignAction(campaignId, { id, chatId, question: asked, model: failed?.model ?? model, period: sent }).catch(unanswered);
      const view = await load();
      // Without an answer it may have arrived all the same.
      if (!result.ok && !view?.turns.some((turn) => turn.id === id)) return setError(result.error);
      sending.done(what);
      setAwaited(id);
      setDraft((now) => (now.trim() === asked ? "" : now));
      focusField();
    });
  };
  const stop = (id: string) =>
    startStopping(async () => {
      const result = await stopAnswerAction(id).catch(unanswered);
      await load();
      if (!result.ok) setError(result.error);
      focusField();
    });
  const remove = async (id: string) => {
    const result = await removeChatAction(id).catch(unanswered);
    if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
    if (id === chatId) go();
    else await load();
  };

  const announced = !last || last.id !== awaited ? "" : busy ? t("writing") : last.error ? errorText(last.error) : t(last.state === "cancelled" ? "stopped" : "finished");

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
        onOpenAutoFocus={(e) => {
          if (!chatId) go(sessionStorage.getItem(remembered) ?? undefined);
          if (!field.current || !hasMouse()) return;
          e.preventDefault();
          field.current.focus();
        }}
      >
        <SheetHeader className="gap-3 pb-3 shadow-[inset_0_-1px_0_var(--border)]">
          <div className="grid gap-1.5 pr-10">
            <SheetTitle className="line-clamp-2 [overflow-wrap:anywhere]">{t("title", { name })}</SheetTitle>
            <SheetDescription className={cn(!empty && "sr-only")}>{t("sees")}</SheetDescription>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Select
              aria-label={t("period")}
              value={chosen}
              onValueChange={(v) => setPicked((p) => ({ ...p, period: v }))}
              options={[...(period ? [{ value: PAGE, label: words.range(period, false) }] : []), ...CHAT_DAYS.map((days) => ({ value: String(days), label: t("days", { days }) }))]}
            />
            <Select
              aria-label={t("model")}
              value={model}
              onValueChange={(v) => setPicked((p) => ({ ...p, model: v as ChatModel }))}
              options={CHAT_MODELS.map((m) => ({ value: m, label: t(`models.${MODEL_TEXT[m]}`), hint: m === "anthropic:claude@sonnet-5.5" ? t("cheaper") : undefined }))}
            />
          </div>
          {Boolean(known?.conversations.length) && (
            <div className="-ml-2.5 flex flex-wrap gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setListed(!listed)}>
                {listed ? t("back") : t("conversations", { count: known?.conversations.length ?? 0 })}
              </Button>
              {(listed || !empty) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    go();
                    setListed(false);
                  }}
                >
                  {t("new")}
                </Button>
              )}
            </div>
          )}
        </SheetHeader>
        {/* Said once when an answer begins and once when it is there, never word by word. */}
        <p role="status" className="sr-only">
          {announced}
        </p>

        {listed && known ? (
          <Conversations
            conversations={known.conversations}
            current={chatId}
            onOpen={(id) => {
              go(id);
              setListed(false);
            }}
            onRemove={remove}
          />
        ) : (
          <>
            <Thread key={chatId} turns={turns}>
              <TideProgress active={!turns && !lost} label={t("loading")} />
              {empty && known?.ready && (
                <div className="grid gap-3">
                  <h3 className="text-xs font-medium text-text-secondary">{t("startersTitle")}</h3>
                  <ul className="grid gap-2">
                    {STARTERS.map((key) => (
                      <li key={key}>
                        <Button
                          type="button"
                          variant="outline"
                          className="h-auto min-h-10 w-full justify-start py-2 text-left font-normal whitespace-normal"
                          // Written into the field, not sent: a question costs money. Words typed there are not replaced.
                          disabled={question !== "" && !STARTERS.some((other) => t(`starters.${other}`) === question)}
                          onClick={() => {
                            setDraft(t(`starters.${key}`));
                            field.current?.focus();
                          }}
                        >
                          {t(`starters.${key}`)}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {turns && turns.length > 0 && (
                <ol className="grid gap-8">
                  {turns.map((turn) => (
                    <TurnItem
                      key={turn.id}
                      turn={turn}
                      level={level}
                      currency={known?.currency ?? ""}
                      canChange={Boolean(known?.canChange)}
                      onChanged={() => {
                        void load();
                        router.refresh();
                      }}
                      retry={
                        turn === last &&
                        turn.state === "failed" &&
                        known?.ready && (
                          <Button type="button" variant="secondary" size="sm" className="justify-self-start" pending={pending} onClick={() => send(turn.question, turn)}>
                            {t("retry")}
                          </Button>
                        )
                      }
                    />
                  ))}
                </ol>
              )}
              {known && !known.ready && (
                <div className={cn("grid justify-items-start gap-3", !empty && "mt-8")}>
                  <p className="text-sm">{errorText("ai_not_configured")}</p>
                  <Link href="/integrations#runware" className={buttonVariants()}>
                    {t("integrations")}
                  </Link>
                </div>
              )}
            </Thread>

            {lost ? (
              <FormMessage error={t("lost")} className="px-4 py-3 shadow-[inset_0_1px_0_var(--border)]" />
            ) : (
              busy &&
              last && (
                // Beside nothing that sends: "Stop" is on the right, "Try again" of a failed answer on the left, "Ask" lower.
                <div className="flex items-center justify-between gap-4 px-4 py-2 shadow-[inset_0_1px_0_var(--border)]">
                  <div className="flex min-w-0 items-start gap-2">
                    <ProgressWave className="mt-1.5 shrink-0 text-brand-ink" />
                    <div className="grid gap-0.5">
                      <p className="text-sm">{t(last.answer ? "writing" : "thinking")}</p>
                      <p className="text-xs text-muted-foreground">{t("goesOn")}</p>
                    </div>
                  </div>
                  <Button type="button" variant="secondary" size="sm" pending={stopping} onClick={() => stop(last.id)}>
                    {t("stop")}
                  </Button>
                </div>
              )
            )}

            {(!known || known.ready) && (
              <form
                className="grid gap-3 p-4 shadow-[inset_0_1px_0_var(--border)]"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (question && !tooLong) send(question);
                }}
              >
                <Textarea
                  ref={field}
                  id={`campaign-chat-${campaignId}`}
                  label={t("question")}
                  help={t("privacy")}
                  placeholder={t("keys")}
                  error={tooLong ? t("tooLong", { count: question.length, max: MAX_QUESTION }) : undefined}
                  rows={3}
                  className="max-h-40 resize-none [field-sizing:content]"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (!e.repeat) e.currentTarget.form?.requestSubmit();
                  }}
                />
                {error && <FormMessage error={errorText(error)} />}
                <div className="flex items-center justify-between gap-4">
                  <p className="text-xs text-muted-foreground tabular-nums">{Boolean(cost) && t("conversationCost", { cost: words.usd(cost as number) })}</p>
                  <Button type="submit" pending={pending} disabled={!question || tooLong || busy || !turns}>
                    {t("ask")}
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** The scrolled part: it goes along with the text only while the reader is at its end. */
function Thread({ turns, children }: { turns: Turn[] | null; children: ReactNode }) {
  const t = useTranslations("campaignChat");
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const shown = useRef<string>(undefined);
  useEffect(() => {
    const newest = turns?.at(-1)?.id;
    if (shown.current !== newest) atEnd.current = true;
    shown.current = newest;
    if (box.current && atEnd.current) box.current.scrollTop = box.current.scrollHeight;
  }, [turns]);
  // An answer flows in between two readings.
  useEffect(() => {
    const el = box.current;
    if (!el?.firstElementChild) return;
    const grown = new ResizeObserver(() => {
      if (atEnd.current) el.scrollTop = el.scrollHeight;
    });
    grown.observe(el);
    grown.observe(el.firstElementChild);
    return () => grown.disconnect();
  }, []);
  return (
    <div
      ref={box}
      role="region"
      aria-label={t("thread")}
      tabIndex={0}
      className="min-h-40 flex-1 overflow-y-auto p-4 -outline-offset-2"
      onScroll={({ currentTarget: el }) => {
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      <div>{children}</div>
    </div>
  );
}

/**
 * The part of an answer that is on the screen: what was there when it appeared stands at once, and so does what `level`
 * brings; the rest flows in word by word. A hidden tab draws no frames, and the first one after it is level again.
 */
function useFlow(text: string, over: boolean, level: boolean) {
  const [shown, setShown] = useState(() => wholeWords(text, over));
  const stands = useRef(shown);
  useEffect(() => {
    const still = level || matchMedia("(prefers-reduced-motion: reduce)").matches;
    let since = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const next = still ? wholeWords(text, over) : flowTo(text, stands.current, Math.max(0, now - since), over);
      if (next !== stands.current) {
        stands.current = next;
        since = now;
        setShown(next);
      }
      if (next < wholeWords(text, over)) frame = requestAnimationFrame(step);
    };
    if (stands.current !== wholeWords(text, over)) frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [text, over, level]);
  return text.slice(0, shown);
}

function TurnItem({ turn, level, currency, canChange, onChanged, retry }: { turn: Turn; level: boolean; currency: string; canChange: boolean; onChanged: () => void; retry: ReactNode }) {
  const t = useTranslations("campaignChat");
  const errorText = useErrorText("campaignChat");
  const words = useWords();
  const over = !isActive(turn);
  const answer = useFlow(turn.answer, over, level);
  // What belongs under an answer waits for its last word.
  const whole = over && answer.length === turn.answer.length;
  return (
    <li className="grid gap-4">
      <div className="grid gap-1.5">
        <h3 className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span className="font-medium text-text-secondary">{turn.by ?? t("someone")}</span>
          <span className="tabular-nums">{words.time(turn.at)}</span>
        </h3>
        <p className="p-3 text-sm whitespace-pre-line shadow-[inset_0_0_0_1px_var(--border)] [overflow-wrap:anywhere]">{turn.question}</p>
        {turn.hidden && <p className="text-xs text-muted-foreground">{t("hidden")}</p>}
      </div>
      <div className="grid gap-3">
        <h4 className="text-xs font-medium text-text-secondary">{t(`models.${MODEL_TEXT[turn.model]}`)}</h4>
        {answer && <AnswerText text={answer} />}
        {whole && turn.state === "cancelled" && <p className="text-sm text-text-secondary">{t("stopped")}</p>}
        {whole && turn.error && <p className={cn("text-sm", turn.state === "failed" ? "text-destructive" : "text-warning")}>{errorText(turn.error)}</p>}
        {whole && canChange && turn.error !== ANSWER_CUT && turn.suggestions.length > 0 && (
          <ul aria-label={t("suggestions")} className="grid justify-items-start gap-3">
            {turn.suggestions.map((s) => (
              <li key={`${s.action}:${s.type}:${s.id}`} className="max-w-full">
                <SuggestionButton suggestion={s} currency={currency} onChanged={onChanged} />
              </li>
            ))}
          </ul>
        )}
        {/* Of this answer alone: the period can be another one for the next question. */}
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
          {whole && turn.costUsd !== null && <span>{t(turn.costKnown ? "cost" : "costAbout", { cost: words.usd(turn.costUsd) })}</span>}
          <span>{t("ofPeriod", { range: words.range(turn.period) })}</span>
          {turn.dataAt && <span>{t("dataAt", { time: words.time(turn.dataAt) })}</span>}
        </p>
        {whole && retry}
      </div>
    </li>
  );
}

/** An advice opens the usual dialog (feature 014), which reads the object live and asks; nothing is changed from here. */
function SuggestionButton({ suggestion: { action, type, id, name, status, budget }, currency, onChanged }: { suggestion: Suggestion; currency: string; onChanged: () => void }) {
  const t = useTranslations("campaignChat.suggest");
  return (
    <ChangeControls type={type} id={id} name={name} currency={currency} status={status} budget={budget} onChanged={onChanged}>
      {(show) => (
        <Button type="button" variant="secondary" className="h-auto min-h-8 max-w-full py-1.5 text-left whitespace-normal [overflow-wrap:anywhere]" onClick={(e) => show(action === "pause" ? "status" : "budget", e.currentTarget)}>
          {t(action, { type, name })}
        </Button>
      )}
    </ChangeControls>
  );
}

function Conversations({ conversations, current, onOpen, onRemove }: { conversations: Conversation[]; current: string | null; onOpen: (id: string) => void; onRemove: (id: string) => Promise<void> }) {
  const t = useTranslations("campaignChat");
  const words = useWords();
  return (
    <ul aria-label={t("list")} className="flex-1 divide-y divide-border overflow-y-auto px-4">
      {conversations.map((c) => (
        <li key={c.id} className={cn("flex items-start justify-between gap-4 py-4", c.id === current && "-ml-4 pl-4 shadow-[inset_2px_0_0_var(--foreground)]")}>
          <button type="button" aria-current={c.id === current ? "true" : undefined} className="group grid min-w-0 flex-1 gap-1 text-left" onClick={() => onOpen(c.id)}>
            <span className={cn("line-clamp-2 text-sm underline-offset-4 [overflow-wrap:anywhere] group-hover:underline", c.id === current && "font-medium")}>{c.title}</span>
            <span className="flex flex-wrap gap-x-3 text-xs text-muted-foreground tabular-nums">
              <span>{c.by ?? t("someone")}</span>
              <span>{words.time(c.at)}</span>
              <span>{t("questions", { count: c.turns })}</span>
              <span>{words.usd(c.costUsd)}</span>
            </span>
          </button>
          <ConfirmRemove size="sm" label={t("remove")} ariaLabel={t("removeNamed", { title: c.title })} title={t("removeTitle")} body={t("removeBody", { title: c.title })} confirm={t("removeConfirm")} onConfirm={() => onRemove(c.id)} />
        </li>
      ))}
    </ul>
  );
}
