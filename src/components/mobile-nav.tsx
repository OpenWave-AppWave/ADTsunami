"use client";

import { Menu } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { type NavCounts, NavLinks } from "@/components/nav-links";
import { SidebarFooter, type SidebarUser } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Wordmark } from "@/components/wave-mark";

export function MobileNav({ user, counts }: { user: SidebarUser; counts: NavCounts }) {
  const t = useTranslations("nav");
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="rounded-full lg:hidden" aria-label={t("openMenu")}>
          <Menu />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 gap-6 p-4" aria-describedby={undefined}>
        <SheetTitle asChild>
          <div>
            <Wordmark />
          </div>
        </SheetTitle>
        <nav aria-label={t("label")} className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          <NavLinks onNavigate={() => setOpen(false)} counts={counts} />
        </nav>
        {/* Links in the footer (and its menus, through the portal) close the drawer like the nav links do. */}
        <div onClick={(event) => (event.target as Element).closest("a") && setOpen(false)}>
          <SidebarFooter user={user} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
