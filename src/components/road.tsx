// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { CSSProperties, ReactNode } from "react";

/*
 * Road: the way from a lead to a won client, drawn as one water level that drops at every stage by exactly the share
 * of leads that got there. The signature (owner #38.5): the level encodes a real quantity (stage ÷ leads), it is
 * engraved in the same ink rows as the door screens' sea, and it appears wherever the lead-to-won road appears (home,
 * statistics).
 *
 * One drawing on every width (critic, 2026-12-20): the stages are columns on the same grid as the primary FigureRow
 * above them, and their levels touch, so the water reads as one band stepping down. The hairline on top is the leads'
 * own level (100 %); the 1 px bed at the bottom is 0 %, so a stage nobody reached is a dry stretch of riverbed rather
 * than a hole in the layout. No text stands on the water: the share belongs in the count's note ("75% leadów"), where
 * it is read with its base. The band itself is hidden from screen readers; the figures say everything it shows.
 * Rows are a subgrid (label, value, note; level; label, value, note), so every stage lines up with its neighbours.
 */
export type RoadStage = {
  key: string;
  /** stage ÷ leads, 0..1 (values over 1 are clamped). */
  share: number;
  /** A <Figure> with the count; its note carries the share with its base. */
  count: ReactNode;
  /** A <Figure> with the cost of one. */
  cost?: ReactNode;
};

export function Road({ stages, label }: { stages: RoadStage[]; label: string }) {
  return (
    <ol
      aria-label={label}
      // Same columns and gaps as FigureRow primary, so each stage stands under a figure of the row above.
      className="grid grid-cols-(--road-cols) gap-x-4 gap-y-1 @xl/main:gap-x-8"
      style={{ "--road-cols": `repeat(${stages.length}, minmax(0, 1fr))` } as CSSProperties}
    >
      {stages.map((s, i) => {
        const share = Math.min(1, Math.max(0, s.share));
        const last = i === stages.length - 1;
        return (
          <li key={s.key} style={{ "--share": share } as CSSProperties} className="row-span-7 grid min-w-0 grid-rows-subgrid">
            <div className="row-span-3 grid grid-rows-subgrid">{s.count}</div>
            <div
              aria-hidden="true"
              className={[
                // The level runs on through the column gap, so neighbouring stages meet in one band.
                "relative my-2 h-12 shadow-[inset_0_1px_0_var(--border),inset_0_-1px_0_var(--input)]",
                last ? "" : "-mr-4 @xl/main:-mr-8",
              ].join(" ")}
            >
              <div className="engraved absolute inset-x-0 bottom-0 h-[calc(var(--share)*100%)] text-foreground shadow-[inset_0_1px_0_currentColor]" />
            </div>
            <div className="row-span-3 grid grid-rows-subgrid pb-3">{s.cost}</div>
          </li>
        );
      })}
    </ol>
  );
}
