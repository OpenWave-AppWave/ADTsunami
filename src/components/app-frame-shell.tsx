"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { AccountMenu } from "@/components/account-menu";
import { AppShell, type NavGroup } from "@/components/app-shell";
import { CommandPalette } from "@/components/command-palette";
import { NAV_GROUPS } from "@/components/nav-links";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { GLYPHS, LogoMark, Wordmark } from "@/components/wave-mark";
import { authClient } from "@/lib/auth-client";
import { forgetUnsavedAds } from "@/lib/unsaved-ad";

// Server Components cannot rewrite cookies; one request per page load lets better-auth renew the 7-day session cookie.
let renewed = false;

export function AppFrameShell({
  collapsed,
  user,
  newLeads,
  proposals,
  banner,
  children,
}: {
  collapsed: boolean;
  user: { id: string; name: string; email: string };
  newLeads: number;
  /** Changes AI assistants proposed that wait for a member. */
  proposals: number;
  banner?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("nav");
  const router = useRouter();
  useEffect(() => {
    if (renewed) return;
    renewed = true;
    void authClient.getSession();
  }, []);

  useEffect(() => forgetUnsavedAds(user.id), [user.id]);

  // "Skip to content" is a plain link: the entry it would add to the history is one the router does not know, so Back
  // changed the address and left the page. Done here because `app-shell.tsx` comes from the design system.
  useEffect(() => {
    const skip = (event: MouseEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof Element && event.target.closest('a[href="#main"]'))) return;
      const main = document.getElementById("main");
      if (!main) return;
      event.preventDefault();
      main.focus({ preventScroll: true });
      main.scrollIntoView();
    };
    document.addEventListener("click", skip);
    return () => document.removeEventListener("click", skip);
  }, []);

  const group = (g: (typeof NAV_GROUPS)[number]): NavGroup => ({
    label: g.key ? t(`groups.${g.key}`) : undefined,
    items: g.items.map(({ href, key, icon }) => ({
      href,
      label: t(key),
      icon,
      exact: href === "/",
      ...(key === "leads" && newLeads > 0 ? { count: newLeads > 999 ? 999 : newLeads, countLabel: t("leadsNew", { count: newLeads }) } : {}),
      ...(key === "approvals" && proposals > 0 ? { count: Math.min(proposals, 999), countLabel: t("approvalsWaiting", { count: proposals }) } : {}),
    })),
  });
  const main = NAV_GROUPS.filter((g) => g.key !== "settings").map(group);
  const settings = NAV_GROUPS.filter((g) => g.key === "settings").map(group);

  async function signOut() {
    await authClient.signOut();
    forgetUnsavedAds();
    router.replace("/sign-in");
    router.refresh();
  }
  const account = (variant: "bar" | "block", rail = false) => (
    <AccountMenu name={user.name} email={user.email} onSignOut={signOut} variant={variant} collapsed={rail} />
  );

  return (
    <AppShell
      brand={<Wordmark name="adtsunami" glyph={GLYPHS.adtsunami} />}
      brandCompact={<LogoMark glyph={GLYPHS.adtsunami} />}
      nav={main}
      navFooter={settings}
      sidebarTop={<CommandPalette />}
      // Only one of the two is mounted (full or rail), so each answers Ctrl+K while it is shown.
      sidebarTopCompact={<CommandPalette compact />}
      sidebarFooter={
        <div className="flex items-center gap-1">
          {account("block")}
          <ThemeToggle side="top" align="start" />
        </div>
      }
      sidebarFooterCompact={
        <div className="grid justify-items-center gap-1">
          {account("block", true)}
          <ThemeToggle side="right" align="end" />
        </div>
      }
      topBarEnd={
        <div className="flex items-center gap-1">
          <CommandPalette compact listen={false} />
          <ThemeToggle />
          {account("bar")}
        </div>
      }
      banner={banner}
      collapsible
      defaultCollapsed={collapsed}
      onCollapsedChange={(next) => {
        document.cookie = `${SIDEBAR_COOKIE}=${next ? SIDEBAR_COLLAPSED : "expanded"}; path=/; max-age=31536000; samesite=lax`;
      }}
    >
      {children}
    </AppShell>
  );
}
