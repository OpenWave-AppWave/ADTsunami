"use client";

import { useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";

/** Copies the comparison's address (dates written out, so it opens the same view later); members only can open it. */
export function CopyLink({ path, label, copied, failed }: { path: string; label: string; copied: string; failed: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    // The result sits before the button, so the page's actions keep their place when it appears.
    <span className="inline-flex items-center">
      <span role="status" className={cn("max-w-60 text-xs", state === "failed" ? "text-destructive" : "text-text-secondary", state !== "idle" && "mr-3")}>
        {state === "copied" ? copied : state === "failed" ? failed : ""}
      </span>
      <Button
        type="button"
        variant="secondary"
        onClick={() =>
          navigator.clipboard.writeText(new URL(path, window.location.origin).href).then(
            () => setState("copied"),
            () => setState("failed"),
          )
        }
      >
        {label}
      </Button>
    </span>
  );
}
