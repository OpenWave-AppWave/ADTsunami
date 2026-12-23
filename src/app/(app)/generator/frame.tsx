import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "cn";
import { type Step, STEPS } from "@/lib/ad-generator/steps";
import { StepTitle } from "./parts";

const linkClass = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

/**
 * One step of a new ad (feature 024): the way back to the list, the steps with a link to every one that is done, the
 * question, and under it the step itself, which ends with the bar that holds the main button at the same place.
 */
export async function Frame({ id, name, step, reached, question = step, made, target, children }: { id?: string; name?: string; step: Step; reached?: Step; /** Another question for the step: `own`, a text the member writes. */ question?: Step | "own"; /** What came out of the ad before. */ made?: ReactNode; /** The existing campaign and ad set the ad goes into. */ target?: ReactNode; children: ReactNode }) {
  const t = await getTranslations("newAd");
  const at = STEPS.indexOf(step);
  // The steps before the one the ad has reached are done; a new ad has none.
  const done = reached ? STEPS.indexOf(reached) : 0;
  return (
    // What takes the focus stays clear of the bar at the bottom.
    <div className="[&_:is(a,button,input,summary,textarea)]:scroll-mb-20 grid min-h-[calc(100dvh-6rem)] w-full max-w-4xl grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-8 lg:min-h-[calc(100dvh-4rem)]">
      <header className="grid gap-5">
        <div className="flex min-w-0 items-baseline justify-between gap-4">
          <Link href="/generator" className={cn(linkClass, "shrink-0")}>
            {t("back")}
          </Link>
          {name && <p className="truncate text-sm text-text-secondary">{name}</p>}
        </div>
        <nav aria-label={t("stepsLabel")}>
          <ol className="grid grid-cols-5 gap-1.5 text-xs sm:gap-3 sm:text-sm">
            {STEPS.map((s, i) => {
              const words = (
                <>
                  <span aria-hidden="true" className="tabular-nums max-sm:hidden">
                    {i + 1}.
                  </span>
                  <span className="min-w-0 truncate">{t(`steps.${s}.short`)}</span>
                </>
              );
              const cell = "flex h-10 min-w-0 items-center gap-1.5";
              // Done, current and to come differ in the rule's weight and the words' tier, not in colour alone.
              return (
                <li key={s} className={cn("min-w-0 border-t-2", i === at ? "border-brand-ink" : i <= done && id ? "border-foreground" : "border-border")}>
                  {i === at ? (
                    <span aria-current="step" className={cn(cell, "font-medium")}>
                      {words}
                    </span>
                  ) : id && i <= done ? (
                    <Link href={`/generator/${id}?step=${s}`} className={cn(cell, "underline-offset-4 hover:underline focus-visible:outline-offset-[-2px]")}>
                      {words}
                      {i < done && <span className="sr-only">{t("stepDone")}</span>}
                    </Link>
                  ) : (
                    <span className={cn(cell, "text-muted-foreground")}>{words}</span>
                  )}
                </li>
              );
            })}
          </ol>
        </nav>
        <div className="grid gap-1">
          <StepTitle key={step}>{t(`steps.${question}.title`)}</StepTitle>
          <p className="max-w-prose text-sm text-text-secondary">{t(`steps.${question}.intro`)}</p>
        </div>
        {target}
        {made && <div>{made}</div>}
      </header>
      {children}
    </div>
  );
}
