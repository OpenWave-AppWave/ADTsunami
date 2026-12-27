"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { AiField } from "@/lib/ad-generator/one-ad-view";

/** Asked again, the AI leaves what the member changed; here they may give fields up to it, none unless they say so. */
export function OverwriteDialog({ fields, priceOf, open, onConfirm, onClose, opener }: { fields: AiField[]; /** What the order costs when it may write over these too. */ priceOf: (over: AiField[]) => number; open: boolean; onConfirm: (over: AiField[]) => void; onClose: () => void; opener: HTMLElement | null }) {
  const t = useTranslations("oneAd");
  const common = useTranslations("common");
  const format = useFormatter();
  const [over, setOver] = useState<AiField[]>([]);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onClose()}>
      <AlertDialogContent
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("overwrite.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("overwrite.body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <fieldset className="grid gap-3">
          <legend className="sr-only">{t("overwrite.legend")}</legend>
          {fields.map((field) => (
            <label key={field} className="flex w-fit cursor-pointer items-center gap-3 text-sm">
              <Checkbox checked={over.includes(field)} onChange={(e) => setOver(e.target.checked ? [...over, field] : over.filter((f) => f !== field))} />
              {t(`fields.${field}`)}
            </label>
          ))}
        </fieldset>
        <AlertDialogFooter>
          <AlertDialogCancel type="button">{common("cancel")}</AlertDialogCancel>
          <Button type="button" onClick={() => onConfirm(over)}>
            {t("versions.paid", { label: t("ai.prepare"), price: format.number(priceOf(over), { style: "currency", currency: "USD" }) })}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
