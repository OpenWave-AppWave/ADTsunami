import { useTranslations } from "next-intl";
import Link from "next/link";
import type { LeadsUnread } from "@/lib/lead-access";

/** One line where verdicts would be: why the leads of some ads are not known, what that holds, and where to fix it when a connection is the reason. */
export function LeadsUnreadNote({ unread: { why, pages, ads }, account }: { unread: LeadsUnread; account?: string }) {
  const t = useTranslations("leadsUnread");
  return (
    <p className="max-w-prose text-sm break-words text-warning">
      {account && `${account}: `}
      {t(why, { pages: pages.join(", "), count: why === "pages" ? pages.length : ads })}
      {(why === "permission" || why === "pages") && (
        <>
          {" "}
          <Link href="/integrations" className="underline underline-offset-4 hover:text-foreground">
            {t("fix")}
          </Link>
        </>
      )}
    </p>
  );
}
