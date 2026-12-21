// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { ReactNode } from "react";
import { cn } from "cn";

type Marker = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "warning" | "neutral" | "danger" | "contact" | "note" | "system";
const MARK: Record<Marker, string> = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
  warning: "bg-warning",
  neutral: "bg-chart-5",
  danger: "bg-destructive",
  contact: "bg-chart-2",
  note: "bg-foreground",
  system: "bg-muted-foreground",
};

/**
 * TimelineList (DESIGN.md v3): a history read from the top, joined by a 1 px rail. Each event has an 8 px square mark
 * on the rail in its kind's colour (a stage in its stage colour, a contact, a note in ink, the system quiet), the
 * sentence, and its time on the right in tabular figures. What a person wrote (a note, a contact note) sits in a framed
 * comment on the card level, at most 68 characters wide, so it reads as their words, not as the app's.
 */
export function TimelineList({
  items,
  label,
}: {
  items: { id: string; at: string; time: string; marker: Marker; title: ReactNode; comment?: ReactNode }[];
  label: string;
}) {
  return (
    <ol aria-label={label} className="relative grid gap-4">
      <span aria-hidden className="absolute top-2 bottom-2 left-[11px] w-px bg-border" />
      {items.map((e) => (
        <li key={e.id} className="relative grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
          <span aria-hidden className={cn("relative mt-1.5 ml-2 size-2", MARK[e.marker])} />
          <div className="grid min-w-0 gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <p className="min-w-0 text-sm">{e.title}</p>
              <time dateTime={e.at} className="text-xs text-muted-foreground tabular-nums">
                {e.time}
              </time>
            </div>
            {e.comment && (
              <div className="surface-panel max-w-[68ch] px-4 py-3 text-sm leading-[1.375rem] whitespace-pre-wrap [overflow-wrap:anywhere]">{e.comment}</div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
