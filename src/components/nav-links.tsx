"use client";

import { ChartColumn, House, Plug, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactElement, type ReactNode, useId } from "react";
import { cn } from "cn";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The navigation by work stage; settings sit at the bottom. */
export const NAV_GROUPS = [
  { key: null, items: [{ href: "/", key: "home", icon: House }] },
  { key: "ads", items: [{ href: "/accounts", key: "accounts", icon: ChartColumn }] },
  {
    key: "settings",
    items: [
      { href: "/integrations", key: "integrations", icon: Plug },
      { href: "/team", key: "team", icon: Users },
    ],
  },
] as const;

/** A tooltip to the right of an icon-only control in the collapsed rail. */
export function RailTip({ label, children }: { label: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function NavLinks({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const t = useTranslations("nav");
  const pathname = usePathname();
  const id = useId();
  return (
    <div className="flex min-h-full flex-col gap-4">
      {NAV_GROUPS.map((group) => (
        <div key={group.key ?? "home"} className={cn("grid gap-1", group.key === "settings" && "mt-auto pt-2")}>
          {group.key &&
            (collapsed ? (
              <>
                <p id={`${id}-${group.key}`} className="sr-only">
                  {t(`groups.${group.key}`)}
                </p>
                <div aria-hidden="true" className="mx-2 mb-1 h-px bg-border" />
              </>
            ) : (
              <p id={`${id}-${group.key}`} className="px-3 pb-0.5 text-xs font-medium text-muted-foreground">
                {t(`groups.${group.key}`)}
              </p>
            ))}
          <ul aria-labelledby={group.key ? `${id}-${group.key}` : undefined} className="grid gap-1">
            {group.items.map(({ href, key, icon: Icon }) => {
              const active = href === "/" ? pathname === "/" : pathname.startsWith(href);
              const link = (
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group/nav relative flex h-9 items-center gap-2 rounded-md text-sm font-medium whitespace-nowrap text-text-secondary transition-colors duration-[120ms] hover:bg-accent hover:text-foreground",
                    collapsed ? "w-10 justify-center" : "px-3",
                    active && "bg-accent text-foreground before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:animate-tide-in before:rounded-full before:bg-brand-ink",
                  )}
                >
                  <Icon className="size-4 shrink-0 transition-transform duration-[240ms] ease-glide group-hover/nav:translate-x-0.5" aria-hidden="true" />
                  <span className={cn(collapsed && "sr-only")}>{t(key)}</span>
                </Link>
              );
              return <li key={href}>{collapsed ? <RailTip label={t(key)}>{link}</RailTip> : link}</li>;
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
