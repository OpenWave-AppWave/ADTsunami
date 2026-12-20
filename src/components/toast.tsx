"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { cn } from "cn";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Toast as T } from "radix-ui";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Button } from "@/components/ui/button";

export type ToastInput = {
  title: string;
  variant?: "success" | "error" | "info" | "warning";
  /** Shows an Undo button; the toast stays longer so it can be reached. */
  undo?: () => void;
};

type Item = ToastInput & { id: number; open: boolean };

const ToastContext = createContext<(toast: ToastInput) => void>(() => {});

/** Shows a short confirmation (or error) after an action, from any client component below the app shell. */
export const useToast = () => useContext(ToastContext);

let nextId = 0;

const ICON = { success: CircleCheck, error: CircleAlert, info: Info, warning: TriangleAlert };
const TONE = { success: "text-success", error: "text-destructive", info: "text-info", warning: "text-warning" };

/**
 * Radix Toast: a labelled live region (errors are announced assertively), F8 reaches it, timers pause while it is
 * hovered or focused, and a swipe to the right dismisses it (the toast keeps going off-screen; a cancelled swipe
 * returns on the ease-out curve). Toasts are for results the person cannot see (an export finished, a background
 * sync) and for errors; a change visible on screen confirms itself. The page stays outside Radix's provider: its
 * state changes as the viewport mounts, and a context change above a page still streaming in makes React drop the
 * server-rendered page and render it again on the client. Apps with a floating control set `--toast-offset`.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("toast");
  const [items, setItems] = useState<Item[]>([]);
  // Closed toasts stay mounted until the next one so their exit animation can play; at most three are shown.
  const push = useCallback((toast: ToastInput) => setItems((list) => [...list.filter((i) => i.open).slice(-2), { ...toast, id: ++nextId, open: true }]), []);
  const close = (id: number) => setItems((list) => list.map((i) => (i.id === id ? { ...i, open: false } : i)));

  return (
    <ToastContext value={push}>
      {children}
      <T.Provider label={t("label")} swipeDirection="right">
        {items.map((item) => {
          const error = item.variant === "error";
          const Icon = ICON[item.variant ?? "success"];
          return (
            <T.Root
              key={item.id}
              open={item.open}
              onOpenChange={(open) => !open && close(item.id)}
              type={error ? "foreground" : "background"}
              duration={item.undo ? 8000 : error ? 7000 : 4000}
              className={cn(
                "surface-float flex items-center gap-3 py-2 pr-2 pl-3 text-sm ease-out",
                "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-4 data-[state=open]:duration-(--duration-toast-in)",
                "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--duration-toast-out)",
                "data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x)",
                "data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-transform data-[swipe=cancel]:duration-(--duration-toast-in)",
                "data-[swipe=end]:animate-out data-[swipe=end]:fade-out-0 data-[swipe=end]:slide-out-to-right-full data-[swipe=end]:duration-(--duration-toast-out) data-[swipe=end]:[--tw-exit-translate-x:calc(var(--radix-toast-swipe-end-x)+100%)]",
              )}
            >
              <Icon aria-hidden="true" strokeWidth={1.5} className={cn("size-4 shrink-0", TONE[item.variant ?? "success"])} />
              <T.Title className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.title}</T.Title>
              {item.undo && (
                <T.Action altText={t("undoAlt")} asChild>
                  <Button size="sm" variant="outline" onClick={item.undo}>
                    {t("undo")}
                  </Button>
                </T.Action>
              )}
              <T.Close asChild>
                <Button size="icon-sm" variant="ghost" aria-label={t("close")}>
                  <X aria-hidden="true" />
                </Button>
              </T.Close>
            </T.Root>
          );
        })}
        <T.Viewport className="fixed right-0 bottom-[var(--toast-offset,0px)] z-(--z-toast) flex w-full max-w-sm flex-col gap-2 p-4 outline-none" />
      </T.Provider>
    </ToastContext>
  );
}
