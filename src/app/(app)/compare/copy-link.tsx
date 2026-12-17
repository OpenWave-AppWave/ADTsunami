"use client";

import { Check, Link2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

/** Copies the comparison's address (dates written out, so it opens the same view later); members only can open it. */
export function CopyLink({ path, label, copied, failed }: { path: string; label: string; copied: string; failed: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <span className="inline-flex items-center gap-2">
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
        {state === "copied" ? <Check aria-hidden /> : <Link2 aria-hidden />}
        {label}
      </Button>
      <span role="status" className="text-xs text-text-secondary">
        {state === "copied" ? copied : state === "failed" ? failed : ""}
      </span>
    </span>
  );
}
