// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { DoorField } from "@/components/door-field";

/**
 * The door screens (sign-in, password reset, invite, new password). A door is passed in seconds, so it may carry the
 * suite's field (DECISIONS #39): the form stands on plain paper above the waterline, and the sea (DoorField → TideField) fills the
 * rest of the screen below it, running to both edges and the bottom. Nothing is drawn under the form. The product's
 * one sentence sits beside the wordmark; language and theme on the right. One column on every width.
 */
export async function AuthLayout({
  title,
  description,
  brand,
  children,
}: {
  title: string;
  description?: ReactNode;
  /** The app's wordmark (`<Wordmark name glyph />`). Required, so no app can show another app's name. */
  brand: ReactNode;
  children?: ReactNode;
}) {
  const t = await getTranslations("authBrand");
  return (
    <div data-door="" className="grid min-h-dvh grid-rows-[auto_auto_minmax(32vh,1fr)]">
      <header className="flex h-16 items-center justify-between gap-6 px-4 sm:px-8">
        <div className="flex min-w-0 items-center gap-4">
          {brand}
          <p className="hidden truncate text-sm text-text-secondary md:block">{t("title")}</p>
        </div>
        <div className="flex items-center gap-2">
          <LocaleSwitcher quiet />
          <ThemeToggle side="bottom" />
        </div>
      </header>
      <main id="main" className="grid justify-items-center px-4 pt-[6vh] pb-12 sm:px-8 sm:pt-[9vh]">
        <div className="grid w-full max-w-sm content-start gap-8">
          <div className="grid gap-1">
            <h1 className="text-2xl font-medium text-balance">{title}</h1>
            {description && <p className="text-sm text-pretty text-text-secondary">{description}</p>}
          </div>
          {children}
        </div>
      </main>
      <div className="relative min-h-0">
        <DoorField />
      </div>
    </div>
  );
}
