"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { FormPreview, type Screen } from "@/app/(app)/campaigns/forms/form-preview";
import { FormSheet } from "@/app/(app)/campaigns/forms/form-sheet";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { LeadForm } from "@/lib/lead-form";

type Page = { id: string; name: string };

/** "Preview" of the form an ad opens: the new one as it will be made, or one the Page has, read live. */
export function FormLook({ page, form, existing }: { page: Page; form: LeadForm | null; existing: { id: string; name: string } | null }) {
  const t = useTranslations("newAd.place.form");
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>("intro");
  const close = () => setOpen(false);
  return (
    <>
      <Button ref={setOpener} type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {t("preview")}
      </Button>
      {existing ? (
        // The list's own sheet; only the names and ids of a row are shown in it.
        open && <FormSheet form={{ ...existing, status: "active", created: null, pageId: page.id, pageName: page.name, leads: 0, qualified: 0, writable: false }} open onClose={close} opener={opener} />
      ) : (
        <Sheet open={open && form !== null} onOpenChange={setOpen}>
          <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-md">
            <SheetHeader className="pr-12">
              <SheetTitle className="[overflow-wrap:anywhere]">{form?.name}</SheetTitle>
              <SheetDescription>{t("previewNew")}</SheetDescription>
            </SheetHeader>
            <div className="p-4 pt-0">{form && <FormPreview form={form} page={page.name} screen={screen} onScreen={setScreen} />}</div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}
