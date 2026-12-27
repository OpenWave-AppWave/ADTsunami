import { useTranslations } from "next-intl";
import { TideProgress } from "@/components/tide-progress";
import type { publishForPage } from "@/lib/ad-publish";

type Detail = NonNullable<Awaited<ReturnType<typeof publishForPage>>>;

/** What goes on with a publish: while the ad is made, the steps done of the plan's steps; else only what is known. */
export function PublishTide({ work, steps }: { work: NonNullable<Detail["work"]>; steps: Detail["steps"] }) {
  const t = useTranslations("publish");
  if (work !== "making") return <TideProgress label={t(`progress.${work}`)} expect={t("progress.expectWork")} />;
  return (
    <TideProgress
      label={t("progress.label")}
      value={steps.filter((s) => s.id).length}
      of={steps.length}
      stages={steps.map((s) => ({ key: s.step, label: t(`result.steps.${s.step}`) }))}
      current={steps.find((s) => !s.id)?.step}
      expect={t("progress.expectPage")}
    />
  );
}
