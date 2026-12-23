"use client";

import { useFormatter, useTranslations } from "next-intl";
import { usePathname, useSearchParams } from "next/navigation";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FormStatus } from "@/lib/lead-form";
// Types only: the server module stays out of the browser bundle.
import type { FormList as Listed } from "@/lib/lead-forms";
import { stickyActionCell, stickyActionHead } from "../sticky-actions";
import { FormMenu } from "./form-menu";

const TONE = { active: "success", draft: "info", archived: "neutral", deleted: "neutral", unknown: "neutral" } as const satisfies Record<FormStatus, string>;
const gone = (status: FormStatus) => status === "archived" || status === "deleted";
// Under 42rem of table these columns fold into lines under the name.
const wide = "hidden @2xl:table-cell";

/**
 * The forms with their Page, state and leads. The filters are in the URL like everywhere, but choosing one only narrows
 * what is already here: asking the server again would read every Page from Meta once more.
 */
export function FormList({ forms, pages }: Pick<Listed, "forms" | "pages">) {
  const t = useTranslations("forms");
  const format = useFormatter();
  const pathname = usePathname();
  const params = useSearchParams();
  const page = pages.find((p) => p.id === params.get("page"))?.id ?? "";
  const state = (["archived", "any"] as const).find((s) => s === params.get("state")) ?? "";
  const show = (next: { page?: string; state?: string }) => {
    const query = new URLSearchParams(Object.entries({ page, state, ...next }).filter(([, value]) => value));
    window.history.replaceState(null, "", query.size ? `${pathname}?${query}` : pathname);
  };
  const shown = forms.filter((f) => (!page || f.pageId === page) && (state === "any" || gone(f.status) === (state === "archived")));
  const day = (created: string | null) => (created ? <time dateTime={created}>{format.dateTime(new Date(created), { dateStyle: "medium" })}</time> : "—");

  return (
    <>
      <div role="search" aria-label={t("filters.label")} className="flex flex-wrap items-end gap-3">
        <div className="grid w-full min-w-0 gap-1.5 @md/main:w-64">
          <Label htmlFor="forms-page">{t("columns.page")}</Label>
          <Select id="forms-page" value={page} markActive onValueChange={(value) => show({ page: value })} options={[{ value: "", label: t("filters.allPages") }, ...pages.map((p) => ({ value: p.id, label: p.name }))]} />
        </div>
        <div className="grid w-full min-w-0 gap-1.5 @md/main:w-56">
          <Label htmlFor="forms-state">{t("columns.state")}</Label>
          <Select id="forms-state" value={state} markActive onValueChange={(value) => show({ state: value })} options={(["", "archived", "any"] as const).map((value) => ({ value, label: t(`filters.states.${value || "current"}`) }))} />
        </div>
        <p role="status" className="figure text-sm text-text-secondary @md/main:mb-1.5">
          {t("filters.count", { count: shown.length })}
        </p>
      </div>
      {shown.length === 0 ? (
        <EmptyState
          compact
          className="px-0"
          title={t("empty.noMatchTitle")}
          description={t("empty.noMatchBody")}
          action={
            <Button type="button" variant="secondary" onClick={() => show({ page: "", state: "any" })}>
              {t("filters.showAll")}
            </Button>
          }
        />
      ) : (
        <Table aria-label={t("title")} containerClassName="max-h-[75dvh]">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.name")}</TableHead>
              <TableHead className={wide}>{t("columns.page")}</TableHead>
              <TableHead className={wide}>{t("columns.state")}</TableHead>
              <TableHead className={wide}>{t("columns.created")}</TableHead>
              <TableHead className={`${wide} text-right`}>{t("columns.leads")}</TableHead>
              <TableHead className={`${wide} text-right`}>{t("columns.qualified")}</TableHead>
              <TableHead className={`${stickyActionHead} w-px`}>
                <span className="sr-only">{t("columns.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.map((form) => (
              <TableRow key={form.id}>
                <TableCell className="whitespace-normal">
                  <div className="grid min-w-0 gap-0.5">
                    <span className="font-medium [overflow-wrap:anywhere]">{form.name}</span>
                    <span className="grid gap-1 text-xs text-text-secondary @2xl:hidden">
                      <span className="[overflow-wrap:anywhere]">{form.pageName}</span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <Badge variant={TONE[form.status]}>{t(`states.${form.status}`)}</Badge>
                        {day(form.created)}
                      </span>
                      <span className="flex flex-wrap gap-x-3">
                        <span>{t("leads", { count: form.leads })}</span>
                        <span>{t("qualified", { count: form.qualified })}</span>
                      </span>
                    </span>
                  </div>
                </TableCell>
                <TableCell className={wide}>
                  <span className="block max-w-56 truncate">{form.pageName}</span>
                </TableCell>
                <TableCell className={wide}>
                  <Badge variant={TONE[form.status]}>{t(`states.${form.status}`)}</Badge>
                </TableCell>
                <TableCell className={wide}>{day(form.created)}</TableCell>
                <TableCell className={`${wide} text-right`}>{format.number(form.leads)}</TableCell>
                <TableCell className={`${wide} text-right`}>{format.number(form.qualified)}</TableCell>
                <TableCell className={stickyActionCell}>
                  <FormMenu form={form} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
}
