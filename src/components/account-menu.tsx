"use client";

import { LogOut, UserRound } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { authClient } from "@/lib/auth-client";
import { BlobAvatar } from "@/components/blob-avatar";

// Several menus mount at once (top bar, sidebar, drawer): the session is renewed once per page load.
let renewed = false;

/** `bar`: avatar and name in the mobile top bar; `block`: name and email at the bottom of the sidebar. */
export function AccountMenu({ name, email, variant = "bar", collapsed = false }: { name: string; email: string; variant?: "bar" | "block"; collapsed?: boolean }) {
  const t = useTranslations();
  const router = useRouter();
  // Server Components cannot rewrite cookies; this request lets better-auth renew the 7-day session cookie.
  useEffect(() => {
    if (renewed) return;
    renewed = true;
    void authClient.getSession();
  }, []);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {variant === "bar" ? (
          <Button variant="ghost" className="gap-2 rounded-full px-2">
            <BlobAvatar seed={email} label={name} size={28} />
            <span className="sr-only">{t("nav.accountMenu")}: </span>
            <span className="sr-only max-w-40 truncate text-sm sm:not-sr-only">{name}</span>
          </Button>
        ) : (
          <Button variant="ghost" className={cn("h-auto min-w-0 gap-2.5 py-1.5 text-left", collapsed ? "size-10 justify-center p-0" : "flex-1 justify-start px-2")}>
            <BlobAvatar seed={email} label={name} size={28} />
            <span className="sr-only">{t("nav.accountMenu")}: </span>
            <span className={cn("grid min-w-0 leading-tight", collapsed && "sr-only")}>
              <span className="truncate text-sm font-medium">{name}</span>
              <span className="truncate text-xs font-normal text-muted-foreground">{email}</span>
            </span>
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={variant === "bar" ? "end" : "start"} side={variant === "bar" ? "bottom" : collapsed ? "right" : "top"} className="w-60">
        <DropdownMenuLabel className="grid gap-0.5">
          <span className="truncate">{name}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/account">
            <UserRound /> {t("nav.account")}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={async () => {
            await authClient.signOut();
            router.replace("/sign-in");
            router.refresh();
          }}
        >
          <LogOut /> {t("common.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
