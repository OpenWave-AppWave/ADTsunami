"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { Menu, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ComponentType, type MouseEvent, type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type NavItem = {
  href: string;
  label: string;
  /** Shown only in the collapsed rail, where it is the only cue. */
  icon?: ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;
  /** New work waiting here: a number beside the label, a dot in the rail. */
  count?: number;
  /** What the count means, for screen readers and the rail tooltip ("4 nowe leady"). */
  countLabel?: string;
  /** "attention": the count is overdue work (red figure, red dot in the rail), not just new work. */
  countTone?: "attention";
  exact?: boolean;
};
/** A group of links; `label` is a small heading over it (screen readers hear it as the list's name). */
export type NavGroup = { label?: string; items: NavItem[] };

/*
 * Shell (STATE-MAPS.md): desktop (sidebar) · rail (collapsed, optional) · narrow (top bar + sheet) · nav item
 * idle/hover/current/focus. The sidebar runs the full height of the page (its colour is on the grid column, not on a
 * box that ends with the first screen). Expanded nav is words only: labels are short and icons said nothing the words
 * did not. The rail (an existing feature: `collapsible`) shows the icons, each with its label as a tooltip; the app keeps
 * the choice (cookie) through `onCollapsedChange` and passes it back as `defaultCollapsed` for the first render. The
 * current item steps up a surface; nothing animates on hover (nav is used all day). Content is capped at 1600 px and is
 * a `@container/main`. Below `lg` the sidebar becomes a 48 px top bar with the same nav in a sheet, which closes when a
 * link is followed.
 */
export function AppShell({
  brand,
  brandCompact,
  nav,
  navFooter,
  sidebarTop,
  sidebarTopCompact,
  sidebarFooter,
  sidebarFooterCompact,
  topBarEnd,
  banner,
  collapsible = false,
  defaultCollapsed = false,
  onCollapsedChange,
  children,
}: {
  brand: ReactNode;
  /** The mark alone, for the rail. */
  brandCompact?: ReactNode;
  nav: NavGroup[];
  /** Pinned at the bottom of the sidebar (settings). */
  navFooter?: NavGroup[];
  /** Under the brand: the Ctrl+K palette trigger. `sidebarTopCompact` is its icon form for the rail. */
  sidebarTop?: ReactNode;
  sidebarTopCompact?: ReactNode;
  /** Under the pinned nav: account menu, theme. */
  sidebarFooter?: ReactNode;
  sidebarFooterCompact?: ReactNode;
  /** Right end of the narrow top bar. */
  topBarEnd?: ReactNode;
  /** A page-wide notice above the content (a broken integration). Note: `banner` and `children` render inside
   * `<main>`, which is a size container (`@container/main`), so `position: fixed` inside them is placed relative to
   * main, not the screen. Something that must float over the screen (a voice dock) belongs outside AppShell. */
  banner?: ReactNode;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  children: ReactNode;
}) {
  const t = useTranslations("shell");
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(collapsible && defaultCollapsed);
  // Following any link in the sheet closes it (also a link to the page already open); the new page takes the focus.
  const closeOnLink = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest("a")) setOpen(false);
  };

  const all = [...nav, ...(navFooter ?? [])].flatMap((g) => g.items);
  // The longest matching href wins, so /settings/leads does not also light /settings.
  const current = all
    .filter((i) => (i.exact ? pathname === i.href : pathname === i.href || pathname.startsWith(`${i.href === "/" ? "" : i.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  const item = (it: NavItem, rail: boolean) => {
    const Icon = it.icon;
    const link = (
      <Link
        href={it.href}
        aria-current={it.href === current ? "page" : undefined}
        aria-label={rail ? [it.label, it.countLabel].filter(Boolean).join(", ") : undefined}
        className={cn(
          // Almanach: the current page is marked like a selected table row, a 2 px ink bar at the leading edge and
          // the label in 500; no pill, no fill (the sidebar stays one plane).
          "relative flex h-8 items-center gap-2 text-sm text-foreground",
          "hover:bg-accent hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-[inset_2px_0_0_var(--foreground)]",
          rail ? "w-8 justify-center" : "justify-between px-2.5 max-lg:h-10",
        )}
      >
        {rail && Icon ? <Icon aria-hidden={true} strokeWidth={1.5} className="size-4" /> : <span className="truncate">{it.label}</span>}
        {!rail && it.count !== undefined && it.count > 0 && (
          <span className={cn("text-xs tabular-nums", it.countTone === "attention" ? "text-destructive" : "text-muted-foreground")}>
            <span aria-hidden="true">{it.count}</span>
            {it.countLabel && <span className="sr-only">{it.countLabel}</span>}
          </span>
        )}
        {rail && it.count !== undefined && it.count > 0 && <span aria-hidden="true" className={cn("absolute top-1 right-1 size-1.5", it.countTone === "attention" ? "bg-destructive" : "bg-brand-ink")} />}
      </Link>
    );
    return (
      <li key={it.href}>
        {rail ? (
          <Tooltip>
            <TooltipTrigger asChild>{link}</TooltipTrigger>
            <TooltipContent side="right">{[it.label, it.countLabel].filter(Boolean).join(", ")}</TooltipContent>
          </Tooltip>
        ) : (
          link
        )}
      </li>
    );
  };

  const list = (group: NavGroup, key: number, rail: boolean) => (
    <div key={key} className="grid gap-1">
      {group.label &&
        (rail ? (
          <span aria-hidden="true" className="mx-auto my-1 h-px w-4 bg-border" />
        ) : (
          <p aria-hidden="true" className="px-2.5 text-xs text-muted-foreground">
            {group.label}
          </p>
        ))}
      <ul className={cn("grid gap-0.5", rail && "justify-items-center")} aria-label={group.label}>
        {group.items.map((it) => item(it, rail))}
      </ul>
    </div>
  );

  const navBody = (rail: boolean) => (
    <>
      <nav aria-label={t("nav")} className="flex flex-1 flex-col justify-between gap-6">
        <div className="grid gap-5">{nav.map((g, i) => list(g, i, rail))}</div>
        {navFooter && navFooter.length > 0 && <div className="grid gap-5">{navFooter.map((g, i) => list(g, i, rail))}</div>}
      </nav>
      {(rail ? sidebarFooterCompact : sidebarFooter) && (
        <div className={cn("grid gap-2 pt-4 shadow-[inset_0_1px_0_var(--border)]", rail && "justify-items-center")}>
          {rail ? sidebarFooterCompact : sidebarFooter}
        </div>
      )}
    </>
  );

  const toggle = collapsible && (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t(collapsed ? "expand" : "collapse")}
          aria-expanded={!collapsed}
          onClick={() => {
            setCollapsed(!collapsed);
            onCollapsedChange?.(!collapsed);
          }}
          className="text-muted-foreground"
        >
          {collapsed ? <PanelLeftOpen strokeWidth={1.5} /> : <PanelLeftClose strokeWidth={1.5} />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{t(collapsed ? "expand" : "collapse")}</TooltipContent>
    </Tooltip>
  );

  return (
    <div className={cn("min-h-dvh bg-background lg:grid", collapsed ? "lg:grid-cols-[4rem_minmax(0,1fr)]" : "lg:grid-cols-[15rem_minmax(0,1fr)]")}>
      <a
        href="#main"
        className="fixed top-2 left-2 z-(--z-toast) -translate-y-16 bg-primary px-3 py-2 text-sm text-primary-foreground focus-visible:translate-y-0"
      >
        {t("skipToContent")}
      </a>

      {/* Desktop sidebar: the column carries the colour, the inner box sticks. */}
      <aside className="hidden bg-sidebar shadow-[inset_-1px_0_0_var(--border)] lg:block">
        <div className={cn("sticky top-0 flex h-dvh flex-col gap-6 overflow-y-auto py-4", collapsed ? "items-center px-2" : "px-3")}>
          <div className={cn("flex min-h-8 items-center gap-2", collapsed ? "flex-col" : "justify-between pl-2.5")}>
            {collapsed ? (brandCompact ?? brand) : brand}
            {toggle}
          </div>
          {(collapsed ? sidebarTopCompact : sidebarTop) && <div className={cn(collapsed && "grid justify-items-center")}>{collapsed ? sidebarTopCompact : sidebarTop}</div>}
          {navBody(collapsed)}
        </div>
      </aside>

      {/* Narrow top bar. */}
      <header className="sticky top-0 z-(--z-header) flex h-12 items-center justify-between gap-2 bg-sidebar px-3 shadow-[inset_0_-1px_0_var(--border)] lg:hidden">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={t("menu")}>
              <Menu aria-hidden="true" strokeWidth={1.5} />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" onClick={closeOnLink} className="flex w-72 flex-col gap-6 bg-sidebar px-3 py-4">
            <SheetTitle className="flex h-8 items-center px-2.5">{brand}</SheetTitle>
            {navBody(false)}
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1 items-center">{brand}</div>
        {topBarEnd}
      </header>

      <main id="main" tabIndex={-1} className="@container/main min-w-0 outline-none">
        {banner}
        <div className="mx-auto grid w-full max-w-[1600px] gap-8 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</div>
      </main>
    </div>
  );
}
