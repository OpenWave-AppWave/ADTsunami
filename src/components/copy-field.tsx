"use client";
// Synced from design-system/ by design-system/sync.mjs. Do not edit here: change the design system and sync.

import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * A read-only value with a copy button. State map (Copy): idle · copied (2 s) · error. The icon swaps by the blur
 * recipe (motion.css `.swap`) and the label swaps in the same grid cell, so the button keeps its width; it returns
 * to idle after 2 s. A clipboard refusal says so in a toast instead of failing silently.
 */
export function CopyField({ value, label }: { value: string; label: string }) {
  const t = useTranslations("common");
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(id);
  }, [copied]);
  return (
    <div className="flex gap-2">
      <Input readOnly value={value} aria-label={label} className="font-mono text-base md:text-xs" onFocus={(e) => e.currentTarget.select()} />
      <Button
        type="button"
        variant="secondary"
        aria-live="polite"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
          } catch {
            toast({ title: t("copyFailed"), variant: "error" });
          }
        }}
      >
        <span className="swap size-4">
          <Copy data-shown={!copied} strokeWidth={1.5} />
          <Check data-shown={copied} strokeWidth={1.5} />
        </span>
        <span className="inline-grid justify-items-start">
          <span className={copied ? "invisible col-start-1 row-start-1" : "col-start-1 row-start-1"}>{t("copy")}</span>
          <span className={copied ? "col-start-1 row-start-1" : "invisible col-start-1 row-start-1"}>{t("copied")}</span>
        </span>
      </Button>
    </div>
  );
}
