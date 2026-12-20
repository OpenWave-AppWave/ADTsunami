"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { Command } from "cmdk";
import { cn } from "cn";
import { Search } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";

/*
 * The look of the Ctrl+K palette, shared by the apps; each app keeps what it searches and where items go.
 * States (STATE-MAPS.md): trigger idle/hover/focus · dialog open · item under the keys (fill) · empty · busy (a line
 * of text, no spinner) · failed. Almanach: a slip laid on the page (modal recipe: fade + 8 px rise, no zoom), the search
 * row stands on the strong rule, items mark the one under the keys with a fill only; there is no "selected" in a palette.
 * The shortcut is a key label in the sans (mono is for figures).
 */
export function PaletteTrigger({
  label,
  shortcut,
  keyshortcuts,
  compact = false,
  className,
}: {
  label: string;
  shortcut: string;
  keyshortcuts: string;
  /** Icon only (the collapsed rail, the narrow top bar); the label is still its name. */
  compact?: boolean;
  className?: string;
}) {
  return (
    <Dialog.Trigger asChild>
      {compact ? (
        <Button variant="ghost" size="icon" aria-label={label} aria-keyshortcuts={keyshortcuts} className={cn("text-muted-foreground", className)}>
          <Search aria-hidden="true" />
        </Button>
      ) : (
        <Button
          variant="outline"
          aria-keyshortcuts={keyshortcuts}
          className={cn("w-full justify-start gap-2 px-2.5 font-normal text-muted-foreground", className)}
        >
          <Search aria-hidden="true" />
          <span className="truncate">{label}</span>
          <kbd aria-hidden="true" className="ml-auto rounded-sm px-1 font-sans text-xs text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]">
            {shortcut}
          </kbd>
        </Button>
      )}
    </Dialog.Trigger>
  );
}

export function PaletteDialog({
  open,
  onOpenChange,
  trigger,
  title,
  label,
  placeholder,
  query,
  onQueryChange,
  onCloseAutoFocus,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  title: string;
  label: string;
  placeholder: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** Where focus goes when the palette closes (default: back to its trigger). An action that opens a page with a field
   * can call `event.preventDefault()` and focus that field instead. */
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-(--z-overlay) bg-(--scrim) ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--duration-modal-out) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-(--duration-modal-in)" />
        <Dialog.Content
          aria-describedby={undefined}
          onCloseAutoFocus={onCloseAutoFocus}
          className="fixed top-[12dvh] left-1/2 z-(--z-modal) w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden surface-float ease-out data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-(--duration-modal-out) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-2 data-[state=open]:duration-(--duration-modal-in)"
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <Command label={label} shouldFilter={false} loop>
            <div className="flex items-center gap-2.5 px-4 shadow-[inset_0_-1px_0_var(--input)]">
              <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <Command.Input
                value={query}
                onValueChange={onQueryChange}
                maxLength={100}
                placeholder={placeholder}
                className="h-12 min-w-0 flex-1 bg-transparent text-base text-foreground outline-hidden placeholder:text-placeholder sm:text-sm"
              />
            </div>
            <Command.List className="max-h-[min(60dvh,26rem)] scroll-py-2 overflow-y-auto py-2">{children}</Command.List>
          </Command>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function PaletteGroup({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <Command.Group
      heading={heading}
      className="[&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground"
    >
      {children}
    </Command.Group>
  );
}

export function PaletteItem({ value, icon, hint, onSelect, children }: { value: string; icon?: ReactNode; hint?: ReactNode; onSelect: () => void; children: ReactNode }) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex h-9 min-w-0 cursor-default items-center gap-2.5 px-4 text-sm text-text-secondary data-[selected=true]:bg-accent data-[selected=true]:text-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {hint && <span className="shrink-0 text-xs text-muted-foreground">{hint}</span>}
    </Command.Item>
  );
}

/** Empty, busy or failed: one line of text where the list would be. */
/** `status`: the note reports a change while the palette is open (searching, a failed search), so it is announced. */
export function PaletteNote({ children, empty = false, status = false }: { children: ReactNode; empty?: boolean; status?: boolean }) {
  const cls = "px-4 py-6 text-sm text-text-secondary";
  return empty ? <Command.Empty className={cls}>{children}</Command.Empty> : <div role={status ? "status" : undefined} className={cls}>{children}</div>;
}
