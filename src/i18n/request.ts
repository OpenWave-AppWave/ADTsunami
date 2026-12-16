import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { LOCALE_COOKIE, pickLocale } from "@/lib/locale";
import { getSession } from "@/lib/session";

export default getRequestConfig(async () => {
  const [session, cookieStore, headerList] = await Promise.all([getSession(), cookies(), headers()]);
  const locale = pickLocale(session?.user.locale, cookieStore.get(LOCALE_COOKIE)?.value, headerList.get("accept-language"));
  return {
    locale,
    timeZone: "Europe/Warsaw",
    messages: (await import(`../../messages/${locale}.json`)).default,
  };
});
