"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { leavesBackTo, leavesTo } from "@/lib/leaving";

/** An address, or an entry of the history. */
type To = string | { key: string };
type Ask = (to: To, from: Element | null) => void;
/** The forms on this page that hold something unsaved; one of them asks for all. */
const asking = new Set<Ask>();
/** For what opens a page without a link (the palette): true when a form on this page has asked about it instead. */
export function heldBack(href: string) {
  const [ask] = asking;
  ask?.(href, document.activeElement);
  return ask !== undefined;
}

/** The entry a member chose to leave for: not asked about again. */
let leavingFor: string | null = null;
/** Where Back led: the same step of the history, so that Forward still finds this page. */
function goBackTo(key: string) {
  leavingFor = key;
  const { finished, committed } = window.navigation.traverseTo(key);
  // Stopped on the way, or gone: the page is still here, and asks again.
  committed?.catch(() => {});
  void finished?.catch(() => {}).finally(() => (leavingFor = null));
}

/**
 * Asks before the page is left while `unsaved`: a click on a link gets the dialog this returns (render it anywhere), a
 * reload or a closed tab the browser's own question. Saved meanwhile, the question closes and the page stays.
 * `router.push` after a save is never held, nor is a link that opens another tab. Back and Forward are held through the
 * Navigation API, which leaves the history as it is. shortcut: a browser without it holds none of them, and none lets a
 * page hold two in a row with nothing touched between: the second Back leaves.
 */
export function useLeaveGuard(unsaved: boolean): ReactNode {
  const t = useTranslations("leave");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState<To>("/");
  const question = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the question is answered: what the member used, or, after it closed, what opened it. */
  const back = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!unsaved) return;
    let opening: ReturnType<typeof setTimeout>;
    const hold: Ask = (to, from) => {
      setTo(to);
      // Asked already, or still fading out after "stay": only where it leads is new.
      if (!question.current?.contains(from)) {
        const layer = from?.closest("[role=menu], [role=dialog]");
        back.current = layer ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(layer.id)}"]`) : (from as HTMLElement | null);
        // A menu that never heard of the click would lie over the question, and leave the page deaf after it.
        layer?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      }
      opening = setTimeout(() => setOpen(true));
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
    const onNavigate = (event: NavigateEvent) => {
      const key = event.defaultPrevented ? null : leavesBackTo(event, location.href);
      if (key === null || key === leavingFor) return;
      event.preventDefault();
      hold({ key }, document.activeElement);
    };
    // Before React hears of the click.
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    window.navigation?.addEventListener("navigate", onNavigate);
    asking.add(hold);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
      window.navigation?.removeEventListener("navigate", onNavigate);
      asking.delete(hold);
      clearTimeout(opening);
      setOpen(false);
    };
  }, [unsaved]);
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogContent
        ref={question}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (back.current?.isConnected ? back.current : document.getElementById("main"))?.focus({ preventScroll: true });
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
              if (typeof to === "string") router.push(to);
              else goBackTo(to.key);
            }}
          >
            {t("leave")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
