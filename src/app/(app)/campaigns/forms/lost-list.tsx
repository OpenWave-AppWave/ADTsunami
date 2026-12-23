import { useTranslations } from "next-intl";
import type { Lost } from "@/lib/lead-form";

/** What a form in Meta has that the form builder does not, by name. */
export function LostList({ title, lost }: { title: string; lost: Lost[] }) {
  const t = useTranslations("forms.lost");
  if (!lost.length) return null;
  return (
    <div className="grid gap-1.5 text-sm">
      <p className="font-medium">{title}</p>
      <ul className="grid list-disc gap-1 pl-5 text-text-secondary">
        {lost.map(({ code, detail }) => (
          <li key={code} className="[overflow-wrap:anywhere]">
            {detail ? t("withDetail", { what: t(code), detail }) : t(code)}
          </li>
        ))}
      </ul>
    </div>
  );
}
