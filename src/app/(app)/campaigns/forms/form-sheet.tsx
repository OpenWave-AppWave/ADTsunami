"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { TideProgress } from "@/components/tide-progress";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { loadForm } from "@/lib/lead-forms";
import { runLong } from "@/lib/run-long";
import { Refusal } from "../refusal";
import type { FormDialogProps } from "./form-menu";
import { FormPreview, type Screen } from "./form-preview";
import { LostList } from "./lost-list";

/** A form as people see it in Meta, read live. */
export function FormSheet({ form, open, onClose, opener }: FormDialogProps) {
  const t = useTranslations("forms");
  const [read, setRead] = useState<Awaited<ReturnType<typeof loadForm>> | null>(null);
  const [screen, setScreen] = useState<Screen>("intro");
  const { pageId, id } = form;
  useEffect(() => {
    let stale = false;
    void runLong("loadForm", pageId, id).then((result) => {
      if (!stale) setRead(result);
    });
    return () => {
      stale = true;
    };
  }, [pageId, id]);
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        className="w-full gap-0 overflow-y-auto sm:max-w-md"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <SheetHeader className="pr-12">
          <SheetTitle className="[overflow-wrap:anywhere]">{form.name}</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">{form.pageName}</SheetDescription>
        </SheetHeader>
        <div className="grid gap-5 p-4 pt-0">
          <TideProgress active={read === null} label={t("view.reading")} />
          {read && !read.ok && <Refusal refused={read} />}
          {read?.ok && (
            <>
              <FormPreview form={read.form} page={form.pageName} screen={screen} onScreen={setScreen} />
              {/* New names concern only a copy. */}
              <LostList title={t("view.notShown")} lost={read.lost.filter((l) => l.code !== "keys")} />
            </>
          )}
          <p className="text-xs text-muted-foreground">
            {t("view.id")} <code className="font-mono break-all select-all">{id}</code>
          </p>
        </div>
      </SheetContent>
    </Sheet>
  );
}
