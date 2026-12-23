"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { FormRow } from "@/lib/lead-forms";
import { ArchiveDialog } from "./archive-dialog";
import { FormSheet } from "./form-sheet";

export type FormDialogProps = { form: FormRow; open: boolean; onClose: () => void; opener: HTMLElement | null };

/** Everything to do with one form: see it, start a corrected copy, archive it. */
export function FormMenu({ form }: { form: FormRow }) {
  const t = useTranslations("forms.actions");
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  // A dialog opens once the menu is gone, so the two never fight over the focus, which later returns to this button.
  const next = useRef<"view" | "archive" | null>(null);
  // `run` makes each opening a new dialog; the last one stays mounted while it fades out.
  const [dialog, setDialog] = useState<{ kind: "view" | "archive"; run: number; open: boolean } | null>(null);
  const label = t("menu", { name: form.name });
  const Dialog = dialog?.kind === "archive" ? ArchiveDialog : FormSheet;
  return (
    <>
      <DropdownMenu>
        <Tooltip>
          {/* Focus that returns here after the menu or the dialog closes is not a request for the hint. */}
          <TooltipTrigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
            <DropdownMenuTrigger asChild>
              <Button ref={setTrigger} type="button" variant="ghost" size="icon-sm" aria-label={label}>
                <Ellipsis aria-hidden />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(e) => {
            const kind = next.current;
            if (!kind) return;
            next.current = null;
            e.preventDefault();
            setDialog({ kind, run: (dialog?.run ?? 0) + 1, open: true });
          }}
        >
          <DropdownMenuItem onSelect={() => void (next.current = "view")}>{t("view")}</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`/campaigns/forms/new?${new URLSearchParams({ copy: form.id, page: form.pageId })}`}>{t("copy")}</Link>
          </DropdownMenuItem>
          {form.writable && form.status === "active" && (
            <DropdownMenuItem variant="destructive" onSelect={() => void (next.current = "archive")}>
              {t("archive")}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog && <Dialog key={dialog.run} form={form} open={dialog.open} onClose={() => setDialog({ ...dialog, open: false })} opener={trigger} />}
    </>
  );
}
