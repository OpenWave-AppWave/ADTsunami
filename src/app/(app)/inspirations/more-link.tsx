import { useTranslations } from "next-intl";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";

/** So many cards a list draws at a time. */
const STEP = 50;

/** How many ads the address asks for (`?show=`), in steps. */
export const shownOf = (value: unknown) => (typeof value === "string" && /^\d{1,5}$/.test(value) ? Math.max(1, Math.ceil(Number(value) / STEP)) * STEP : STEP);

/** The next cards of a list the server reads; the address keeps how far it is open. */
export function MoreLink({ path, query, shown, of }: { path: string; query: Record<string, string | null>; shown: number; of: number }) {
  const t = useTranslations("inspirations");
  if (shown >= of) return null;
  const params = new URLSearchParams({ ...Object.fromEntries(Object.entries(query).filter((e): e is [string, string] => Boolean(e[1]))), show: String(shown + STEP) });
  return (
    <Link href={`${path}?${params}`} scroll={false} prefetch={false} className={buttonVariants({ variant: "secondary", size: "lg", className: "justify-self-start" })}>
      {t("more")}
    </Link>
  );
}
