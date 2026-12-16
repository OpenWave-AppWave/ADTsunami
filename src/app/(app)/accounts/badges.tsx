import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

const STATUS_TONE: Record<number, "success" | "danger" | "warning" | "neutral"> = { 1: "success", 2: "danger", 3: "warning", 7: "warning", 8: "warning", 9: "warning", 100: "neutral", 101: "neutral" };

const KNOWN_REASONS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]);

/** Meta's account_status as a badge, with Meta's disable reason underneath when it gives one. */
export function AccountStatusBadge({ status, disableReason = 0 }: { status: number; disableReason?: number }) {
  const t = useTranslations("accounts");
  const tone = STATUS_TONE[status];
  return (
    <span className="inline-grid justify-items-start gap-0.5">
      <Badge variant={tone ?? "neutral"}>{tone ? t(`status.${status}`) : t("status.unknown")}</Badge>
      {disableReason > 0 && <span className="text-xs text-muted-foreground">{t(`disableReason.${KNOWN_REASONS.has(disableReason) ? disableReason : "other"}`)}</span>}
    </span>
  );
}

/** Why an account does not update: no access, disconnected, or its connection needs reconnecting. Nothing when fine. */
export function AccessBadge({ access, connectionStatus }: { access: string; connectionStatus: string | null }) {
  const t = useTranslations("accounts.access");
  if (access === "no_access" || access === "disconnected") return <Badge variant="warning">{t(access)}</Badge>;
  if (connectionStatus === "needs_reconnect") return <Badge variant="danger">{t("needs_reconnect")}</Badge>;
  return null;
}
