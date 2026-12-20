// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import { cn } from "cn";
import type { ComponentProps } from "react";
import { Label } from "@/components/ui/label";
import { controlClass } from "@/components/ui/control";

type TextareaProps = ComponentProps<"textarea"> & { id: string; label: string; help?: string; error?: string };

/** Labelled multi-line field, the textarea counterpart of Field (same states: hover, focus, invalid, read-only, disabled). */
export function Textarea({ id, label, help, error, className, ...props }: TextareaProps) {
  const describedBy = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <textarea
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        className={cn(controlClass, "min-h-20 resize-y px-2.5 py-1.5 leading-5", className)}
        {...props}
      />
      {help && (
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {help}
          </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
