"use client";

import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";
import { type KeyboardEvent, useRef, useState } from "react";
import { cn } from "cn";
import { PREVIEW_FORMATS, type PreviewFormat } from "@/lib/ad-preview";
import { Button } from "@/components/ui/button";

type State = { status: "loading" } | { status: "ready"; src: string } | { status: "none" } | { status: "failed" };

type Loaded = { ok: boolean; src?: string | null };

/** Meta's preview of an existing ad, through the app's route. */
const adLoader = (adId: string) => async (format: PreviewFormat): Promise<Loaded> => {
  const response = await fetch(`/api/ads/${adId}/meta-preview?format=${format}`);
  const body = (await response.json()) as Loaded;
  return response.ok ? body : { ok: false };
};

/**
 * Meta's own preview of the ad (feature 008), loaded only after the member asks for it: the browser then connects to
 * Facebook (said next to the button). One tab per placement; each is read on demand and kept for this visit. `load`
 * reads another preview (feature 015: an ad that does not exist yet) instead of an ad's.
 */
export function MetaPreview({ adId, load: read = adLoader(adId ?? "") }: { adId?: string; load?: (format: PreviewFormat) => Promise<Loaded> }) {
  const t = useTranslations("ads.meta");
  const [shown, setShown] = useState(false);
  const [format, setFormat] = useState<PreviewFormat>(PREVIEW_FORMATS[0]);
  const [states, setStates] = useState<Partial<Record<PreviewFormat, State>>>({});
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const load = async (next: PreviewFormat) => {
    setFormat(next);
    if (states[next] && states[next]?.status !== "failed") return;
    setStates((s) => ({ ...s, [next]: { status: "loading" } }));
    let state: State = { status: "failed" };
    try {
      const body = await read(next);
      if (body.ok) state = body.src ? { status: "ready", src: body.src } : { status: "none" };
    } catch {
      // Network failure: shown as failed, the tab can be pressed again.
    }
    setStates((s) => ({ ...s, [next]: state }));
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, Home: -index, End: PREVIEW_FORMATS.length - 1 - index }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = (index + step + PREVIEW_FORMATS.length) % PREVIEW_FORMATS.length;
    tabs.current[next]?.focus();
    void load(PREVIEW_FORMATS[next]);
  };

  if (!shown) {
    return (
      <div className="grid justify-items-start gap-2">
        <Button
          type="button"
          variant="outline"
          aria-describedby="meta-preview-note"
          onClick={() => {
            setShown(true);
            void load(format);
          }}
        >
          <ExternalLink aria-hidden />
          {t("show")}
        </Button>
        <p id="meta-preview-note" className="max-w-prose text-xs text-text-secondary">
          {t("note")}
        </p>
      </div>
    );
  }

  const state = states[format];
  return (
    <div className="grid gap-3">
      <div role="tablist" aria-label={t("formatsLabel")} className="flex flex-wrap gap-1.5">
        {PREVIEW_FORMATS.map((f, i) => {
          const selected = f === format;
          return (
            <button
              key={f}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`meta-tab-${f}`}
              aria-selected={selected}
              aria-controls="meta-preview-panel"
              tabIndex={selected ? 0 : -1}
              onKeyDown={(e) => onKey(e, i)}
              onClick={() => void load(f)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium outline-none transition-colors duration-120 focus-visible:ring-[3px] focus-visible:ring-ring/50",
                selected ? "border-brand-ink bg-accent font-semibold text-foreground" : "border-border text-text-secondary hover:bg-accent hover:text-foreground",
              )}
            >
              {t(`formats.${f}`)}
            </button>
          );
        })}
      </div>
      <div id="meta-preview-panel" role="tabpanel" aria-labelledby={`meta-tab-${format}`} className="grid min-h-40 justify-items-start">
        {state?.status === "ready" ? (
          <iframe
            key={state.src}
            src={state.src}
            title={t("frameTitle", { format: t(`formats.${format}`) })}
            sandbox="allow-scripts allow-same-origin allow-popups"
            referrerPolicy="no-referrer"
            loading="lazy"
            className="h-[42rem] w-full max-w-[30rem] rounded-lg border border-border bg-white"
          />
        ) : (
          <p role="status" className={cn("text-sm", state?.status === "failed" ? "text-destructive" : "text-text-secondary")}>
            {state?.status === "none" ? t("none") : state?.status === "failed" ? t("failed") : t("loading")}
          </p>
        )}
      </div>
      <p className="max-w-prose text-xs text-text-secondary">{t("note")}</p>
    </div>
  );
}
