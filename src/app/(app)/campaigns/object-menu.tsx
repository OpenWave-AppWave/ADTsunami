"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
// Types only: the server modules stay out of the browser bundle.
import type { AdObject } from "@/db/schema";
import { ChatPanel, type Range } from "./[id]/chat-panel";
import type { ChangeMode, ShowChange } from "./change-controls";
import { CopyDialog } from "./copy-dialog";
import { MaxCplDialog } from "./max-cpl-dialog";
import { RemoveDialog } from "./remove-dialog";
import { SwitchOnDialog } from "./switch-on-dialog";

type ObjectRef = { type: AdObject; id: string; name: string; accountId: string; currency: string };
export type ObjectDialogProps = ObjectRef & { open: boolean; onClose: () => void; opener: HTMLElement | null };

type Props = ObjectRef & {
  /** Members may change this object: without it only the links show. */
  editable: boolean;
  details?: string;
  edit?: string;
  compare?: string;
  /** Starts an ad set in this campaign, or an ad in this ad set. */
  add?: string;
  /** Opens the 014 dialog: the budget only where the object holds one. */
  change?: { show: ShowChange; budget: boolean; active: boolean };
  /** An ad whose ad set or campaign is off: it can be switched on with them (feature 032). */
  switchOn?: boolean;
  /** The period of the list, for the questions to the AI about its campaign. */
  period?: Range;
  /** In the header of the object's own page, not in a table row. */
  ownPage?: boolean;
};

/** Everything to do with one campaign, ad set or ad, behind one button: in its row and on its own page. */
export function ObjectMenu({ editable, details, edit, add, compare, change, switchOn, period, ownPage = false, ...object }: Props) {
  const t = useTranslations("campaigns.actions");
  const page = useTranslations("campaignPage");
  const controls = useTranslations("changes.controls");
  const chat = useTranslations("campaignChat");
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  // A dialog opens once the menu is gone, so the two never fight over the focus, which later returns to this button.
  const next = useRef<ChangeMode | "copy" | "remove" | "maxCpl" | "switchOn" | "chat" | null>(null);
  // `run` makes each opening a new dialog; the last one stays mounted while it fades out.
  const [dialog, setDialog] = useState<{ kind: "copy" | "remove" | "maxCpl" | "switchOn"; run: number; open: boolean } | null>(null);
  // Null: never opened. Apart from the others, because the words typed there stay.
  const [asking, setAsking] = useState<boolean | null>(null);
  const label = t("menu", { name: object.name });
  const dialogProps = dialog && { ...object, open: dialog.open, onClose: () => setDialog({ ...dialog, open: false }), opener: trigger };
  const link = (href: string | undefined, text: string) =>
    href && (
      <DropdownMenuItem asChild>
        <Link href={href}>{text}</Link>
      </DropdownMenuItem>
    );
  return (
    <>
      <DropdownMenu>
        <Tooltip>
          {/* Focus that returns here after the menu or the dialog closes is not a request for the hint. */}
          <TooltipTrigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
            <DropdownMenuTrigger asChild>
              <Button ref={setTrigger} type="button" variant={ownPage ? "secondary" : "ghost"} size={ownPage ? "icon" : "icon-sm"} aria-label={label}>
                <Ellipsis aria-hidden />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            const chosen = next.current;
            if (!chosen) return;
            next.current = null;
            e.preventDefault();
            if (chosen === "copy" || chosen === "remove" || chosen === "maxCpl" || chosen === "switchOn") setDialog({ kind: chosen, run: (dialog?.run ?? 0) + 1, open: true });
            else if (chosen === "chat") setAsking(true);
            else change?.show(chosen, trigger);
          }}
        >
          {link(details, t("details"))}
          {/* On its own page the button stands beside this menu. */}
          {object.type === "campaign" && !ownPage && <DropdownMenuItem onSelect={() => void (next.current = "chat")}>{chat("open")}</DropdownMenuItem>}
          {editable && link(add, t(object.type === "campaign" ? "addAdset" : "addAd"))}
          {editable && link(edit, t("edit"))}
          {editable && <DropdownMenuItem onSelect={() => void (next.current = "copy")}>{t("copy")}</DropdownMenuItem>}
          {link(compare, page("compareWith"))}
          {object.type === "campaign" && <DropdownMenuItem onSelect={() => void (next.current = "maxCpl")}>{t("maxCpl")}</DropdownMenuItem>}
          {change?.budget && <DropdownMenuItem onSelect={() => void (next.current = "budget")}>{controls("budget")}</DropdownMenuItem>}
          {change && <DropdownMenuItem onSelect={() => void (next.current = "status")}>{controls(change.active ? "pause" : "resume")}</DropdownMenuItem>}
          {editable && switchOn && <DropdownMenuItem onSelect={() => void (next.current = "switchOn")}>{t("switchOn")}</DropdownMenuItem>}
          {editable && (
            <DropdownMenuItem variant="destructive" onSelect={() => void (next.current = "remove")}>
              {t("remove")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {asking !== null && <ChatPanel campaignId={object.id} name={object.name} period={period} open={asking} onOpenChange={setAsking} opener={trigger} />}
      {dialog?.kind === "copy" && dialogProps && <CopyDialog key={dialog.run} {...dialogProps} />}
      {dialog?.kind === "maxCpl" && dialogProps && <MaxCplDialog key={dialog.run} {...dialogProps} />}
      {dialog?.kind === "switchOn" && dialogProps && <SwitchOnDialog key={dialog.run} {...dialogProps} />}
      {dialog?.kind === "remove" && dialogProps && <RemoveDialog key={dialog.run} {...dialogProps} ownPage={ownPage} />}
    </>
  );
}
