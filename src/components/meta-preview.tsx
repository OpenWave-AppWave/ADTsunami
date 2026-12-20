"use client";

import { useTranslations } from "next-intl";
import { type KeyboardEvent, useId, useRef, useState } from "react";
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

/** The size of Meta's frame; the loading block holds it too, so nothing moves when the frame arrives. */
const FRAME = "h-[42rem] w-full max-w-[30rem]";

/**
 * Meta's own preview of the ad (feature 008), loaded only after the member asks for it: the browser then connects to
 * Facebook (said next to the button). The placements are a list of tabs (current = the leading ink bar and 500, as
 * every list marks its current item), beside the frame when there is room, above it in a narrow column; each is read on
 * demand and kept for this visit. `load` reads another preview (feature 015: an ad that does not exist yet) instead of
 * an ad's.
 */
export function MetaPreview({ adId, load: read = adLoader(adId ?? "") }: { adId?: string; load?: (format: PreviewFormat) => Promise<Loaded> }) {
  const t = useTranslations("ads.meta");
  const tError = useTranslations("error");
  const labelId = useId();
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
      // Network failure: shown as failed, with a retry.
    }
    setStates((s) => ({ ...s, [next]: state }));
  };

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = PREVIEW_FORMATS.length - 1;
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: -index, End: last - index }[event.key];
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
          variant="secondary"
          aria-describedby="meta-preview-note"
          onClick={() => {
            setShown(true);
            void load(format);
          }}
        >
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
    <div className="@container grid gap-3">
      <div className="grid items-start gap-5 @3xl:grid-cols-[16rem_minmax(0,30rem)]">
        <div className="grid gap-2">
          <p id={labelId} className="text-xs text-muted-foreground">
            {t("formatsLabel")}
          </p>
          <div role="tablist" aria-orientation="vertical" aria-labelledby={labelId} className="grid">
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
                  className="flex min-h-8 items-center px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-accent focus-visible:outline-offset-[-2px] aria-selected:font-medium aria-selected:shadow-[inset_2px_0_0_var(--foreground)]"
                >
                  {t(`formats.${f}`)}
                </button>
              );
            })}
          </div>
        </div>
        <div id="meta-preview-panel" role="tabpanel" aria-labelledby={`meta-tab-${format}`} className="grid min-w-0 justify-items-start">
          {state?.status === "ready" ? (
            <iframe
              key={state.src}
              src={state.src}
              title={t("frameTitle", { format: t(`formats.${format}`) })}
              sandbox="allow-scripts allow-same-origin allow-popups"
              referrerPolicy="no-referrer"
              loading="lazy"
              className={`${FRAME} border border-border bg-white`}
            />
          ) : state?.status === "failed" ? (
            <div role="alert" className="grid justify-items-start gap-3">
              <p className="text-sm text-destructive">{t("failed")}</p>
              <Button type="button" variant="secondary" onClick={() => void load(format)}>
                {tError("retry")}
              </Button>
            </div>
          ) : state?.status === "none" ? (
            <p role="status" className="text-sm text-text-secondary">
              {t("none")}
            </p>
          ) : (
            <div role="status" className={FRAME}>
              <span className="sr-only">{t("loading")}</span>
              <div aria-hidden="true" className="skeleton skeleton-delay size-full rounded-none" />
            </div>
          )}
        </div>
      </div>
      <p className="max-w-prose text-xs text-text-secondary">{t("note")}</p>
    </div>
  );
}
