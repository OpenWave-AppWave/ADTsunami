"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/*
 * The account menu of every app: who is signed in, the account page, sign out. The app passes what signing out does.
 * States: trigger idle/hover/focus · open · collapsed rail (avatar only, name for screen readers).
 * `bar`: the avatar in the narrow top bar. `block`: name and e-mail at the foot of the sidebar, where the person looks
 * for "who am I signed in as".
 */
export function AccountMenu({
  name,
  email,
  accountHref = "/account",
  onSignOut,
  variant = "bar",
  collapsed = false,
}: {
  name: string;
  email: string;
  accountHref?: string;
  onSignOut: () => void | Promise<void>;
  variant?: "bar" | "block";
  collapsed?: boolean;
}) {
  const t = useTranslations("account");
  const block = variant === "block";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className={cn(
            "min-w-0 gap-2.5 text-left font-normal",
            block ? (collapsed ? "size-10 p-0" : "h-auto flex-1 justify-start px-2 py-1.5") : "size-10 p-0",
          )}
        >
          <BlobAvatar seed={email} label={name} size={24} />
          <span className="sr-only">{t("menu")}: </span>
          <span className={cn("grid min-w-0 leading-tight", (!block || collapsed) && "sr-only")}>
            <span className="truncate text-sm font-medium">{name}</span>
            <span className="truncate text-xs text-muted-foreground">{email}</span>
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={block ? "start" : "end"} side={block ? (collapsed ? "right" : "top") : "bottom"} className="w-60">
        <DropdownMenuLabel className="grid gap-0.5 font-normal">
          <span className="truncate text-sm font-medium text-foreground">{name}</span>
          <span className="truncate text-xs text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={accountHref}>
            {t("page")}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void onSignOut()}>
          {t("signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
