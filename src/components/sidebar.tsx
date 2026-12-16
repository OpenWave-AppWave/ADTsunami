"use client";

import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "cn";
import { AccountMenu } from "@/components/account-menu";
import { type NavCounts, NavLinks, RailTip } from "@/components/nav-links";
import { SIDEBAR_COLLAPSED, SIDEBAR_COOKIE } from "@/components/sidebar-cookie";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LogoMark, Wordmark } from "@/components/wave-mark";

export type SidebarUser = { name: string; email: string };

/** The account block (menu with sign-out, theme), at the bottom of the sidebar and the drawer. */
export function SidebarFooter({ user, collapsed = false }: { user: SidebarUser; collapsed?: boolean }) {
  return (
    <div className={cn("grid gap-3 border-t border-border pt-3", collapsed && "justify-items-center")}>
      <div className={cn("flex items-center gap-1", collapsed && "flex-col")}>
        <AccountMenu name={user.name} email={user.email} variant="block" collapsed={collapsed} />
        <ThemeToggle side={collapsed ? "right" : "top"} align={collapsed ? "end" : "start"} />
      </div>
    </div>
  );
}

/** The desktop sidebar; collapses to an icon rail, remembered in a cookie the server reads for the first render. */
export function Sidebar({ collapsed: initial, user, counts }: { collapsed: boolean; user: SidebarUser; counts: NavCounts }) {
  const t = useTranslations("nav");
  const [collapsed, setCollapsed] = useState(initial);
  function toggle() {
    setCollapsed(!collapsed);
    document.cookie = `${SIDEBAR_COOKIE}=${collapsed ? "expanded" : SIDEBAR_COLLAPSED}; path=/; max-age=31536000; samesite=lax`;
  }
  const toggleButton = (
    <Button variant="ghost" size="icon" onClick={toggle} aria-label={t(collapsed ? "expand" : "collapse")} className="shrink-0 text-text-secondary">
      {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
    </Button>
  );
  return (
    <TooltipProvider>
      <aside
        className={cn(
          "glass-panel sticky top-0 hidden h-dvh shrink-0 flex-col gap-6 overflow-x-hidden border-y-0 border-l-0 py-4 transition-[width] duration-[240ms] ease-glide motion-reduce:transition-none md:flex",
          collapsed ? "w-16 px-3" : "w-60 px-4",
        )}
      >
        {/* Same tree in both modes, so the toggle keeps keyboard focus. */}
        <div className={cn("flex items-center gap-2 pt-1", collapsed ? "flex-col gap-3" : "justify-between pl-3")}>
          {collapsed ? <LogoMark /> : <Wordmark className="whitespace-nowrap" />}
          <RailTip label={t(collapsed ? "expand" : "collapse")}>{toggleButton}</RailTip>
        </div>
        <nav aria-label={t("label")} className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          <NavLinks collapsed={collapsed} counts={counts} />
        </nav>
        <SidebarFooter user={user} collapsed={collapsed} />
      </aside>
    </TooltipProvider>
  );
}
