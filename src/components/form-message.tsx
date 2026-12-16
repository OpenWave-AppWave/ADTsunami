import { cn } from "cn";

/** Result line under a form: errors interrupt screen readers, confirmations do not. */
export function FormMessage({ error, success, className }: { error?: string | null; success?: string | null; className?: string }) {
  if (error) {
    return (
      <p role="alert" className={cn("text-sm text-destructive", className)}>
        {error}
      </p>
    );
  }
  return (
    <p role="status" className={cn("text-sm text-success", className)}>
      {success}
    </p>
  );
}
