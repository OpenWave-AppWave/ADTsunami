import { useTranslations } from "next-intl";
import { useErrorText } from "@/lib/error-text";

export type Refused = { error: string; detail?: string };

/** Why an edit, a copy or a removal was refused: our sentence, then Meta's own explanation as a quote. */
export function Refusal({ refused }: { refused: Refused | null }) {
  const t = useTranslations("adActions");
  const errorText = useErrorText("adActions");
  if (!refused) return null;
  return (
    <div role="alert" className="grid max-w-prose gap-1 text-sm">
      <p className="text-destructive">{errorText(refused.error)}</p>
      {refused.detail && <p className="[overflow-wrap:anywhere] text-text-secondary">{t("metaSays", { detail: refused.detail })}</p>}
    </div>
  );
}
