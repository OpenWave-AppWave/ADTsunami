// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.
import type { ComponentProps, ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

/**
 * `aside`: a link that belongs to the field (e.g. "Nie pamiętasz hasła?"), set on the label's line, right-aligned.
 * `reveal`: a password field gets a "show password" toggle (door screens, where the member types a password they then
 * cannot see; working screens keep saved secrets masked).
 */
type FieldProps = ComponentProps<typeof Input> & { id: string; label: string; help?: string; error?: string; aside?: ReactNode; reveal?: boolean };

/** Labelled input with its help and error lines. The error says what to do, in one line, under the field. */
export function Field({ id, label, help, error, aside, reveal, className, type, ...props }: FieldProps) {
  const describedBy = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="grid gap-1.5">
      {aside ? (
        <div className="flex items-baseline justify-between gap-3">
          <Label htmlFor={id}>{label}</Label>
          {aside}
        </div>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {type === "password" && reveal ? (
        <PasswordInput id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={className} {...props} />
      ) : (
        <Input id={id} type={type} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={className} {...props} />
      )}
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
