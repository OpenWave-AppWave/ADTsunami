import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { LeadsUnreadNote } from "@/components/leads-unread";
// Types only: the server modules stay out of the browser bundle.
import type { Notes } from "@/lib/stats";

/**
 * Under the figures of a period: whose days are missing (`whole`: the figures are of the other accounts; else there is no cost and
 * no change), whose are missing from the changes alone, and why there is no change or up to which hour it is counted. Then whose
 * leads are not known and how much went to something else than leads (`other`, written out), which the cost of a lead leaves out.
 */
export function PeriodNotes({ missing, whole = false, withoutBefore = [], compare, unread = [], withoutLeads = [], leadsCompared, other }: Partial<Notes> & Pick<Notes, "missing"> & { other?: string | null }) {
  const [t, all] = [useTranslations("periodNotes"), useTranslations()];
  const format = useFormatter();
  const day = (date: string) => format.dateTime(new Date(`${date}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  return (
    <div className="mt-1 grid max-w-prose gap-1 text-sm text-text-secondary empty:hidden">
      {missing.map(({ id, name, gap, storedSince, syncedAt }) => (
        <p key={id} className="break-words">
          {t(`${whole ? "without" : "partly"}.${syncedAt === null || storedSince === null ? "never" : gap}`, { account: name, date: storedSince ? day(storedSince) : "", time: syncedAt ? format.dateTime(syncedAt, { dateStyle: "medium", timeStyle: "short" }) : "" })}{" "}
          <Link href={`/accounts/${id}${gap === "end" ? "" : "#backfill-title"}`} className="underline underline-offset-4 hover:text-foreground">
            {all(gap === "end" ? "campaigns.openAccount" : "analysis.stored.fetch")}
          </Link>
        </p>
      ))}
      {withoutBefore.length > 0 && <p className="break-words">{t("withoutBefore", { accounts: withoutBefore.join(", ") })}</p>}
      {compare && <p className="text-xs text-muted-foreground">{all(compare === "sameHour" || compare === "sameHourLeads" ? `analysis.${compare}` : `periodNotes.${compare}`)}</p>}
      {unread.map(({ account, unread }) => (
        <LeadsUnreadNote key={account} account={account} unread={unread} />
      ))}
      {withoutLeads.length > 0 && <p className="break-words">{leadsCompared ? t("withoutLeads", { accounts: withoutLeads.join(", ") }) : all(unread.length > 0 ? "analysis.notCompared" : "analysis.notComparedBefore")}</p>}
      {other && <p>{all("campaigns.otherSpend", { amount: other })}</p>}
    </div>
  );
}
