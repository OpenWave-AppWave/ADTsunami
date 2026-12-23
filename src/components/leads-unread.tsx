import { useTranslations } from "next-intl";
import Link from "next/link";
import type { LeadsUnread } from "@/lib/lead-access";

/** One line where verdicts would be: why the account's leads cannot be read, so nothing is judged by them, and where to fix it. */
export function LeadsUnreadNote({ unread: { why, pages }, account }: { unread: LeadsUnread; account?: string }) {
  const t = useTranslations("leadsUnread");
  return (
    <p className="max-w-prose text-sm break-words text-warning">
      {account && `${account}: `}
      {why === "permission" || !pages.length ? t("permission") : t("pages", { pages: pages.join(", "), count: pages.length })}{" "}
      <Link href="/integrations" className="underline underline-offset-4 hover:text-foreground">
        {t("fix")}
      </Link>
    </p>
  );
}
