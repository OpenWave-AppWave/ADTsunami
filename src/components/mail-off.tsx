import { useTranslations } from "next-intl";
import Link from "next/link";

/** Said beside every choice of e-mail as a channel while the team has no mail server: nothing would go out. */
export function MailOff() {
  const t = useTranslations("mailOff");
  return (
    <p className="max-w-prose text-sm text-warning">
      {t("text")}{" "}
      <Link href="/integrations#mail" className="underline underline-offset-4 hover:text-foreground">
        {t("fix")}
      </Link>
    </p>
  );
}
