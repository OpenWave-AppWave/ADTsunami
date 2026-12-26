import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { libraryState } from "@/lib/ad-library";
import { LIBRARY_COUNTRIES, LIBRARY_ORDERS, libraryQuery } from "@/lib/ad-library-rows";
import { withoutQueryValues } from "@/lib/db";
import { DEFAULT_TEAM_TIME_ZONE, localTime } from "@/lib/report-period";
import { requireMember } from "@/lib/session";
import { Head } from "./head";
import { LibrarySearch } from "./search";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("inspirations"))("title") };
}

// The languages of the library's countries, with those of their largest groups of newcomers.
const LANGUAGES = ["bg", "cs", "da", "de", "el", "en", "es", "et", "fi", "fr", "hr", "hu", "it", "lt", "lv", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "uk"];

/** Ads of other advertisers from Meta's Ad Library (feature 031). The address holds the search; the browser runs it, because it takes seconds. */
export default async function InspirationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await requireMember();
  const [params, t, locale, { blocked }] = await Promise.all([searchParams, getTranslations("inspirations"), getLocale(), withoutQueryValues(libraryState(user.id))]);
  const one = (key: string) => (typeof params[key] === "string" ? params[key] : undefined);
  const query = libraryQuery.parse({ q: one("q"), page: one("page"), country: one("country"), status: one("status"), media: one("media"), language: one("language") });
  const names = (type: "region" | "language", codes: readonly string[]) => {
    const name = new Intl.DisplayNames(locale, { type });
    return codes.map((value) => ({ value, label: name.of(value) ?? value })).sort((a, b) => a.label.localeCompare(b.label, locale));
  };
  return (
    <div className="grid gap-8">
      <Head intro={t("search.intro")} />
      <LibrarySearch
        query={query}
        firstOrder={LIBRARY_ORDERS.find((order) => order === one("order")) ?? LIBRARY_ORDERS[0]}
        blocked={blocked}
        today={localTime(new Date(), DEFAULT_TEAM_TIME_ZONE).date}
        countries={[{ value: "ALL", label: t("search.allCountries") }, ...names("region", LIBRARY_COUNTRIES)]}
        languages={[{ value: "", label: t("search.anyLanguage") }, ...names("language", LANGUAGES)]}
      />
    </div>
  );
}
