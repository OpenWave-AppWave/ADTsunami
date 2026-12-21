// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";

type Tone = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6" | "warning" | "neutral" | "danger";
const MARK: Record<Tone, string> = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
  warning: "bg-warning",
  neutral: "bg-chart-5",
  danger: "bg-destructive",
};

/**
 * StagePath (DESIGN.md v3): where a lead stands on its journey. The steps in order, each a square mark joined by a
 * rule; steps reached are filled in their stage colour and the rule up to them is ink, steps ahead are hollow. The
 * current step is in 500 with `aria-current="step"`. A lead that left the journey shows its exit after the last step
 * it reached, in its status colour. Words carry every state; colour repeats them.
 */
export function StagePath({
  steps,
  current,
  exit,
  label,
}: {
  steps: { key: string; label: string; tone: Tone }[];
  /** Index of the last step reached. */
  current: number;
  exit?: { label: string; tone: Extract<Tone, "warning" | "neutral" | "danger"> };
  label: string;
}) {
  const items = [...steps.slice(0, current + 1).map((s) => ({ ...s, reached: true, exit: false })), ...(exit ? [{ key: "exit", ...exit, reached: true, exit: true }] : []), ...(exit ? [] : steps.slice(current + 1).map((s) => ({ ...s, reached: false, exit: false })))];
  const now = exit ? items.length - 1 : current;
  return (
    <ol aria-label={label} className="flex flex-wrap items-center gap-y-2 text-xs">
      {items.map((s, i) => (
        <li key={s.key} aria-current={i === now ? "step" : undefined} className="flex items-center">
          {i > 0 && <span aria-hidden className={cn("mx-2 h-px w-4 @md:w-6", s.reached ? "bg-foreground" : "bg-border")} />}
          <span className={cn("flex items-center gap-1.5 whitespace-nowrap", i === now ? "font-medium text-foreground" : s.reached ? "text-text-secondary" : "text-muted-foreground")}>
            <span aria-hidden className={cn("size-2", s.reached ? MARK[s.tone] : "shadow-[inset_0_0_0_1px_var(--input)]")} />
            {s.label}
          </span>
        </li>
      ))}
    </ol>
  );
}
