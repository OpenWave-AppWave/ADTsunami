import { useTranslations } from "next-intl";
import { CAMPAIGN_PAGES } from "@/components/nav-links";
import { SectionTabs } from "@/components/section-tabs";

/** The tabs under the header of `/campaigns` and the pages that moved under it from the menu. */
export function CampaignTabs() {
  const t = useTranslations("campaigns.sections");
  return (
    <SectionTabs
      label={t("label")}
      tabs={[{ href: "/campaigns", label: t("campaigns") }, ...CAMPAIGN_PAGES.map(({ href, key }) => ({ href, label: t(key) }))]}
    />
  );
}
