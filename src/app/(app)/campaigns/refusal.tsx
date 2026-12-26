import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";

export type Refused = { error: string; detail?: string };

/** Meta's own explanation of a refusal, as a quote. */
export function MetaSays({ detail }: { detail?: string | null }) {
  const t = useTranslations("adActions");
  return detail ? <p className="[overflow-wrap:anywhere] text-sm text-text-secondary">{t("metaSays", { detail })}</p> : null;
}

/** Why an edit, a copy or a removal was refused: our sentence, then Meta's own explanation as a quote. */
export function Refusal({ refused }: { refused: Refused | null }) {
  const errorText = useErrorText("adActions");
  if (!refused) return null;
  return (
    <div role="alert" className="grid max-w-prose gap-1 text-sm">
      <p className="text-destructive">{errorText(refused.error)}</p>
      <MetaSays detail={refused.detail} />
    </div>
  );
}
