import { useFormatter, useLocale, useTranslations } from "next-intl";
import type { JoinedAdset } from "@/lib/ad-join";
import { metaAmountToMajor } from "@/lib/meta-currency";

/** What an existing ad set decides for an ad in it, as the items of `Facts`: its budget, audience and dates. */
export function useAdsetFacts(currency: string): (adset: JoinedAdset) => { key: string; label: string; value: string }[] {
  const t = useTranslations("newAd.adset");
  const format = useFormatter();
  const names = new Intl.DisplayNames(useLocale(), { type: "region", fallback: "code" });
  const day = (at: string) => format.dateTime(new Date(at), { dateStyle: "medium" });
  return ({ budget, countries, otherPlaces, ageMin, ageMax, start, end }) => {
    const amount = budget && format.number(Number(metaAmountToMajor(BigInt(budget.units), currency)), { style: "currency", currency });
    const places = [...countries.map((c) => names.of(c) ?? c), otherPlaces && t(countries.length ? "morePlaces" : "places")].filter((p): p is string => Boolean(p));
    const dates = [start && Date.parse(start) > Date.now() && t("from", { date: day(start) }), end ? t("until", { date: day(end) }) : t("noEnd")].filter(Boolean).join(", ");
    return [
      { key: "adset-budget", label: t("budget"), value: budget ? t(budget.kind, { amount: amount ?? "" }) : t("inCampaign") },
      { key: "adset-audience", label: t("audience"), value: t("who", { places: places.length ? format.list(places) : t("places"), min: ageMin ?? 18, max: ageMax ?? 65 }) },
      { key: "adset-dates", label: t("dates"), value: dates },
    ];
  };
}
