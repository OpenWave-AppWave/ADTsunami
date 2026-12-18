import { TriangleAlert } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account-menu";
import { CommandPalette } from "@/components/command-palette";
import { MobileNav } from "@/components/mobile-nav";
import { Sidebar } from "@/components/sidebar";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { ToastProvider } from "@/components/toast";
import { Wordmark } from "@/components/wave-mark";
import { connectionWarnings } from "@/lib/connections";
import { newLeadCount } from "@/lib/leads";

export async function AppShell({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, format, store, warnings, newLeads] = await Promise.all([getTranslations(), getFormatter(), cookies(), connectionWarnings(), newLeadCount()]);
  const counts = { leads: newLeads };
  const toIntegrations = (chunks: ReactNode) => (
    <Link href="/integrations" className="font-medium underline underline-offset-2">
      {chunks}
    </Link>
  );
  const account = { name: user.name, email: user.email };
  return (
    <ToastProvider>
      <div className="flex min-h-dvh">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          {t("common.skipToContent")}
        </a>
        <Sidebar collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED} user={account} counts={counts} />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="glass-float sticky top-0 z-30 flex h-14 items-center gap-1 border-x-0 border-t-0 px-3 sm:gap-2 sm:px-4 md:px-6">
            <MobileNav user={account} counts={counts} />
            {/* Below 360 px the name would push the controls off screen: the mark alone, still named for screen readers. */}
            <Wordmark className="lg:hidden" nameClassName="max-[359px]:sr-only" />
            <div className="flex-1" />
            <CommandPalette />
            <div className="flex items-center gap-1 sm:gap-2 lg:hidden">
              <ThemeToggle />
              <AccountMenu name={user.name} email={user.email} />
            </div>
          </header>
          {/* A size container: page layouts break on the room they get (the sidebar takes 240 px from lg), not the viewport. */}
          <main id="main" className="@container/main mx-auto w-full max-w-6xl flex-1 p-4 md:p-6">
            {(warnings.expiring.length > 0 || warnings.broken.length > 0) && (
              <section aria-labelledby="connection-banner" className={`mb-5 grid gap-1.5 rounded-lg border p-4 text-sm ${warnings.broken.length ? "border-destructive/30 bg-destructive/10" : "border-warning/30 bg-warning/10"}`}>
                <h2 id="connection-banner" className="flex items-center gap-2 font-semibold">
                  <TriangleAlert aria-hidden className={warnings.broken.length ? "size-4 text-destructive" : "size-4 text-warning"} />
                  {t("shell.banner.title")}
                </h2>
                <ul className="grid gap-1">
                  {warnings.broken.map((label) => (
                    <li key={`broken-${label}`}>{t.rich("shell.banner.broken", { label, link: toIntegrations })}</li>
                  ))}
                  {warnings.expiring.map((w) => (
                    <li key={`expiring-${w.label}`}>
                      {t.rich("shell.banner.expiring", { label: w.label, date: format.dateTime(w.expiresAt, { dateStyle: "medium" }), link: toIntegrations })}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}
