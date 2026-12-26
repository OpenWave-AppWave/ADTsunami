"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { leavesTo } from "@/lib/leaving";

type Ask = (href: string, from: Element | null) => void;
/** The forms on this page that hold something unsaved; one of them asks for all. */
const asking = new Set<Ask>();
/** For what opens a page without a link (the palette): true when a form on this page has asked about it instead. */
export function heldBack(href: string) {
  const [ask] = asking;
  ask?.(href, document.activeElement);
  return ask !== undefined;
}

/**
 * Asks before the page is left while `unsaved`: a click on a link gets the dialog this returns (render it anywhere), a
 * reload or a closed tab the browser's own question. `router.push` after a save is never held, nor is a link that opens
 * another tab. shortcut: the browser's Back inside the app is not held (Next.js has no way to); use the Navigation API
 * once its router does.
 */
export function useLeaveGuard(unsaved: boolean): ReactNode {
  const t = useTranslations("leave");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [href, setHref] = useState("/");
  /** Where the focus goes once the question is answered: what the member used, or, after it closed, what opened it. */
  const back = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!unsaved) return;
    const hold: Ask = (to, from) => {
      const layer = from?.closest("[role=menu], [role=dialog]");
      back.current = layer ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(layer.id)}"]`) : (from as HTMLElement | null);
      // A menu that never heard of the click would lie over the question, and leave the page deaf after it.
      layer?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      setHref(to);
      setTimeout(() => setOpen(true));
    };
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;
      const to = link && !event.defaultPrevented ? leavesTo(link, event, location.href) : null;
      if (to === null) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      hold(to, link);
    };
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    // Before React hears of the click.
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    asking.add(hold);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
      asking.delete(hold);
    };
  }, [unsaved]);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (back.current?.isConnected ? back.current : document.getElementById("main"))?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("body")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel type="button">{t("stay")}</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            onClick={() => {
              back.current = null;
              setOpen(false);
              router.push(href);
            }}
          >
            {t("leave")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
