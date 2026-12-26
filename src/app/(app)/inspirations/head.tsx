import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { SectionTabs } from "@/components/section-tabs";

/** The top of the three lists of `/inspirations`. */
export function Head({ intro }: { intro: string }) {
  const t = useTranslations("inspirations");
  return (
    <div className="grid gap-5">
      <PageHeader title={t("title")} description={intro} />
      <SectionTabs
        label={t("tabs.label")}
        tabs={[
          { href: "/inspirations", label: t("tabs.search") },
          { href: "/inspirations/competitors", label: t("tabs.competitors") },
          { href: "/inspirations/saved", label: t("tabs.saved") },
        ]}
      />
    </div>
  );
}

/** What the figures and the bar on the cards mean, once above every list of ads. */
export function Reading({ children }: { children?: ReactNode }) {
  const t = useTranslations("inspirations");
  return (
    <p className="max-w-3xl text-sm text-text-secondary">
      {t("truth")} {t("axis")} {children}
    </p>
  );
}
