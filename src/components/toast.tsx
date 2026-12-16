"use client";

import { cn } from "cn";
import { CircleAlert, CircleCheck, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { Toast as T } from "radix-ui";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { Button } from "@/components/ui/button";

export type ToastInput = {
  title: string;
  variant?: "success" | "error";
  /** Shows an Undo button; the toast stays longer so it can be reached. */
  undo?: () => void;
};

type Item = ToastInput & { id: number; open: boolean };

const ToastContext = createContext<(toast: ToastInput) => void>(() => {});

/** Shows a short confirmation (or error) after an action, from any client component below the app shell. */
export const useToast = () => useContext(ToastContext);

let nextId = 0;

/**
 * Radix Toast: a labelled live region (errors are announced assertively), F8 reaches it, timers pause while it is
 * hovered or focused, and a swipe to the right dismisses it.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("toast");
  const [items, setItems] = useState<Item[]>([]);
  // Closed toasts stay mounted until the next one so their exit animation can play; at most three are shown.
  const push = useCallback((toast: ToastInput) => setItems((list) => [...list.filter((i) => i.open).slice(-2), { ...toast, id: ++nextId, open: true }]), []);
  const close = (id: number) => setItems((list) => list.map((i) => (i.id === id ? { ...i, open: false } : i)));

  return (
    <ToastContext value={push}>
      <T.Provider label={t("label")} swipeDirection="right">
        {children}
        {items.map((item) => {
          const error = item.variant === "error";
          const Icon = error ? CircleAlert : CircleCheck;
          return (
            <T.Root
              key={item.id}
              open={item.open}
              onOpenChange={(open) => !open && close(item.id)}
              type={error ? "foreground" : "background"}
              duration={item.undo ? 8000 : error ? 7000 : 4000}
              className={cn(
                "glass-float flex items-center gap-3 rounded-lg p-3 pl-4 text-sm shadow-lg",
                "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-2 data-[state=open]:duration-240",
                "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-120",
                "data-[swipe=move]:translate-x-(--radix-toast-swipe-move-x) data-[swipe=cancel]:translate-x-0 data-[swipe=cancel]:transition-transform data-[swipe=end]:animate-out data-[swipe=end]:fade-out-0",
              )}
            >
              <Icon aria-hidden="true" className={cn("size-4 shrink-0", error ? "text-destructive" : "text-success")} />
              <T.Title className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{item.title}</T.Title>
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
        <T.Viewport className="fixed right-0 bottom-0 z-[100] flex w-full max-w-sm flex-col gap-2 p-4 outline-none" />
      </T.Provider>
    </ToastContext>
  );
}
