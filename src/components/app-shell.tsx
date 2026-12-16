import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { AccountMenu } from "@/components/account-menu";
import { MobileNav } from "@/components/mobile-nav";
import { Sidebar } from "@/components/sidebar";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { ToastProvider } from "@/components/toast";
import { Wordmark } from "@/components/wave-mark";

export async function AppShell({ user, children }: { user: { id: string; name: string; email: string }; children: ReactNode }) {
  const [t, store] = await Promise.all([getTranslations(), cookies()]);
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
        <Sidebar collapsed={store.get(SIDEBAR_COOKIE)?.value === SIDEBAR_COLLAPSED} user={account} />
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="glass-float sticky top-0 z-30 flex h-14 items-center gap-2 border-x-0 border-t-0 px-4 md:hidden">
            <MobileNav user={account} />
            <Wordmark />
            <div className="flex-1" />
            <div className="flex items-center gap-2">
              <ThemeToggle />
              <AccountMenu name={user.name} email={user.email} />
            </div>
          </header>
          <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 md:p-6">
            {children}
          </main>
        </div>
      </div>
    </ToastProvider>
  );
}
