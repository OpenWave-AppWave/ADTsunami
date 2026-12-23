// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { ReactNode } from "react";
import { cn } from "cn";

export type TimelineMarker = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "success" | "warning" | "neutral" | "danger" | "contact" | "note" | "system";
const MARK: Record<TimelineMarker, string> = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
  success: "bg-success",
  warning: "bg-warning",
  neutral: "bg-chart-5",
  danger: "bg-destructive",
  contact: "bg-chart-2",
  note: "bg-foreground",
  system: "bg-muted-foreground",
};

export type TimelineEntryProps = {
  /** ISO time of the event, for `<time dateTime>`. */
  at: string;
  /** The time as the page shows it. */
  time: string;
  marker: TimelineMarker;
  title: ReactNode;
  /** What a person wrote: a framed comment. */
  comment?: ReactNode;
  /** One quiet control after the time (delete, undo). */
  action?: ReactNode;
  /** More of the event under it at the full width (a player, a list of changes, a form). */
  children?: ReactNode;
  /** The `li`'s DOM id, for links to one entry. */
  id?: string;
  className?: string;
};

/**
 * TimelineList (DESIGN.md v3): a history read from the top, joined by a 1 px rail. Each event has an 8 px square mark
 * on the rail in its kind's colour (a stage in its stage colour, a contact, a note in ink, a done task in success, the
 * system quiet), the sentence, and its time on the right in tabular figures. What a person wrote (a note, a contact
 * note) sits in a framed comment on the card level, at most 68 characters wide, so it reads as their words, not as the
 * app's. Pass `items` for plain events, or `TimelineEntry` children when an entry has its own behaviour (a delete with
 * Undo that hides it, a player): the entry keeps the rail's layout either way.
 */
export function TimelineList({
  items,
  label,
  children,
}: {
  items?: ({ id: string } & Omit<TimelineEntryProps, "id">)[];
  label: string;
  children?: ReactNode;
}) {
  return (
    <ol aria-label={label} className="relative grid gap-4">
      <span aria-hidden className="absolute top-2 bottom-2 left-[11px] w-px bg-border" />
      {items?.map(({ id, ...e }) => <TimelineEntry key={id} {...e} />)}
      {children}
    </ol>
  );
}

/** One event on a TimelineList's rail. */
export function TimelineEntry({ at, time, marker, title, comment, action, children, id, className }: TimelineEntryProps) {
  return (
    <li id={id} className={cn("relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3", className)}>
      <span aria-hidden className={cn("relative mt-1.5 ml-2 size-2", MARK[marker])} />
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
          <p className="min-w-0 text-sm">{title}</p>
          <span className="flex items-center gap-1">
            <time dateTime={at} className="text-xs text-muted-foreground tabular-nums">
              {time}
            </time>
            {action}
          </span>
        </div>
        {comment && (
          <div className="surface-panel max-w-[68ch] px-4 py-3 text-sm leading-[1.375rem] whitespace-pre-wrap [overflow-wrap:anywhere]">{comment}</div>
        )}
        {children}
      </div>
    </li>
  );
}
