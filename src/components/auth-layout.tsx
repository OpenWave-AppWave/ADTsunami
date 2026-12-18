import { Check } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Wordmark } from "@/components/wave-mark";

/** Three swells of the AppWave wave across the foot of the brand panel. Decorative. */
function Tide() {
  return (
    <svg viewBox="0 0 400 120" preserveAspectRatio="none" fill="none" aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-32 w-full">
      <path d="M0 60c33-22 67-22 100 0s67 22 100 0 67-22 100 0 67 22 100 0v60H0Z" className="fill-brand/10" />
      <path d="M0 60c33-22 67-22 100 0s67 22 100 0 67-22 100 0 67 22 100 0" className="stroke-brand-ink/60" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      <path d="M0 86c33-16 67-16 100 0s67 16 100 0 67-16 100 0 67 16 100 0v34H0Z" className="fill-brand/10" />
      <path d="M0 86c33-16 67-16 100 0s67 16 100 0 67-16 100 0 67 16 100 0" className="stroke-text-decor/60" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** The public pages (sign-in, password reset, invite, new password): brand panel beside the form from `lg`, the form alone below. */
export async function AuthLayout({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  const t = await getTranslations("authBrand");
  return (
    <main className="grid min-h-dvh place-items-center p-4 lg:p-8">
      {/* The form column is exactly as wide as the form, so the pair sits centred with one even gap between them. */}
      <div className="grid w-full max-w-sm gap-6 lg:max-w-4xl lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:items-stretch lg:gap-8">
        <div className="glass-panel relative hidden min-h-[30rem] overflow-hidden rounded-xl p-10 pb-40 lg:grid lg:content-start lg:gap-8">
          <Wordmark large />
          {/* Not a heading: the form's title is the page's h1 and comes later in the document. */}
          <p className="max-w-sm text-3xl leading-tight font-semibold tracking-tight text-balance">{t("title")}</p>
          <ul className="grid gap-3 text-sm text-text-secondary">
            {Object.keys(t.raw("points") as Record<string, string>).map((key) => (
              <li key={key} className="flex items-center gap-3">
                <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-brand/20 text-brand-ink">
                  <Check className="size-3.5" strokeWidth={2.25} />
                </span>
                {t(`points.${key}`)}
              </li>
            ))}
          </ul>
          <Tide />
        </div>
        <div className="grid content-center gap-6 lg:py-10">
          <Wordmark large className="justify-self-center lg:hidden" />
          <section className="glass-dense grid w-full animate-enter gap-5 justify-self-center rounded-xl p-6 sm:p-8">
            <div className="grid gap-1.5">
              <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
              {description && <p className="text-sm text-text-secondary">{description}</p>}
            </div>
            {children}
          </section>
          <div className="flex items-center justify-center gap-2">
            <LocaleSwitcher />
            <ThemeToggle />
          </div>
        </div>
      </div>
    </main>
  );
}
