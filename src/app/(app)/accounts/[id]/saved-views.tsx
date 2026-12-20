"use client";

import { Ellipsis } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useState, useTransition } from "react";
import { cn } from "cn";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AnalysisView } from "@/lib/analysis-views";
import { useErrorText } from "@/lib/error-text";
import { createViewAction, deleteViewAction, renameViewAction } from "../actions";
import { chip } from "./analysis-parts";

type Editing = { mode: "create" } | { mode: "rename"; view: AnalysisView } | null;

/**
 * The team's saved views (FR-108): each applies its filters on this account; "Save view" names the current filters for
 * everyone; rename and delete from each view's menu.
 */
export function SavedViews({ accountId, views, query }: { accountId: string; views: AnalysisView[]; query: string }) {
  const t = useTranslations("adAccount.analysis.views");
  const common = useTranslations("common");
  const errorText = useErrorText("adAccount.analysis.views");
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [editing, setEditing] = useState<Editing>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AnalysisView | null>(null);

  const edit = (next: Editing) => {
    setEditing(next);
    setName(next?.mode === "rename" ? next.view.name : "");
    setError(null);
  };
  const submit = () =>
    startTransition(async () => {
      const trimmed = name.trim();
      const result = editing?.mode === "rename" ? await renameViewAction(editing.view.id, trimmed) : await createViewAction(trimmed, query);
      if (!result.ok) return setError(errorText(result.error));
      toast({ title: t(editing?.mode === "rename" ? "renamed" : "saved", { name: trimmed }) });
      edit(null);
    });
  const remove = (view: AnalysisView) =>
    startTransition(async () => {
      const result = await deleteViewAction(view.id);
      setDeleting(null);
      if (!result.ok) toast({ title: errorText(result.error), variant: "error" });
      else toast({ title: t("deleted", { name: view.name }) });
    });

  return (
    <div className="grid gap-3">
      <div role="group" aria-label={t("label")} className="flex flex-wrap items-center gap-x-2 gap-y-3">
        <span className="me-1 text-xs text-muted-foreground">{t("label")}</span>
        {views.map((v) => {
          const current = v.query === query;
          return (
            <span key={v.id} className="inline-flex max-w-full items-center">
              {/* The view and its menu read as one chip: the menu's rule overlaps the link's by 1 px. */}
              <Link href={v.query ? `/accounts/${accountId}?${v.query}` : `/accounts/${accountId}`} scroll={false} aria-current={current ? "true" : undefined} className={cn(chip(current), "rounded-e-none")}>
                <span className="truncate">{v.name}</span>
              </Link>
              <DropdownMenu>
                <Tooltip>
                  {/* Focus that returns here after the menu or a dialog closes is not a request for the hint. */}
                  <TooltipTrigger asChild onFocus={(e) => !e.currentTarget.matches(":focus-visible") && e.preventDefault()}>
                    <DropdownMenuTrigger asChild>
                      <button type="button" aria-label={t("options", { name: v.name })} className={cn(chip(current), "-ms-px rounded-s-none px-1.5")}>
                        <Ellipsis aria-hidden className="size-3.5" />
                      </button>
                    </DropdownMenuTrigger>
                  </TooltipTrigger>
                  <TooltipContent>{t("options", { name: v.name })}</TooltipContent>
                </Tooltip>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => edit({ mode: "rename", view: v })}>{t("rename")}</DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(v)}>
                    {t("delete")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          );
        })}
        {views.length === 0 && <span className="text-xs text-text-secondary">{t("none")}</span>}
        {editing === null && (
          <Button type="button" variant="secondary" size="sm" onClick={() => edit({ mode: "create" })}>
            {t("save")}
          </Button>
        )}
      </div>
      {editing && (
        <form
          className="flex max-w-xl flex-wrap items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="grid min-w-0 flex-1 basis-56 gap-1">
            <label htmlFor="analysis-view-name" className="sr-only">
              {editing.mode === "rename" ? t("renameLabel", { name: editing.view.name }) : t("name")}
            </label>
            <Input
              id="analysis-view-name"
              autoFocus
              required
              maxLength={60}
              placeholder={t("name")}
              value={name}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? "analysis-view-error" : undefined}
              onChange={(e) => setName(e.target.value)}
            />
            {error && (
              <p id="analysis-view-error" role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <Button type="submit" pending={pending} pendingLabel={t(editing.mode === "rename" ? "renaming" : "saving")}>
            {editing.mode === "rename" ? t("renameConfirm") : t("saveConfirm")}
          </Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => edit(null)}>
            {common("cancel")}
          </Button>
        </form>
      )}
      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && !pending && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("deleteTitle", { name: deleting?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("deleteBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel type="button" disabled={pending}>
              {common("cancel")}
            </AlertDialogCancel>
            <Button type="button" variant="destructive" pending={pending} pendingLabel={t("deleting")} onClick={() => deleting && remove(deleting)}>
              {t("deleteConfirm")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
