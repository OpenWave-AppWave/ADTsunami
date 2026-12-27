import { useTranslations } from "next-intl";
import { adsManagerUrl } from "@/lib/ads-manager-url";

/** Beside what makes another ad while nobody knows about this one: where to look first. `said`: the reason above says it already. */
export function MayExist({ accountId, adsetId, said }: { accountId: string; adsetId: string | null; said: boolean }) {
  const t = useTranslations("publish.result");
  return (
    <div className="grid justify-items-start gap-1.5 text-sm">
      {!said && <p className="max-w-prose text-warning">{t("mayExist")}</p>}
      <a href={adsManagerUrl(accountId, "adset", adsetId)} target="_blank" rel="noopener noreferrer" className="w-fit underline underline-offset-4">
        {t("openAdsManager")}
        <span className="sr-only"> {t("opensNewTab")}</span>
      </a>
    </div>
  );
}
