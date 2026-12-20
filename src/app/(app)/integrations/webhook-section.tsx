"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Skeleton } from "@/components/skeleton";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { WebhookState } from "@/lib/zernio-webhooks";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { ConfirmRemove } from "./meta-form";
import { useErrorText } from "@/lib/error-text";

export type WebhookPanelView = {
  state: WebhookState;
  address: string;
  lastEventAt: Date | null;
  updatedAt: Date | null;
  updatedBy: string | null;
  failed: { count: number; more: boolean } | null;
  elsewhere?: string;
};

const TONE: Record<Exclude<WebhookState, "not_public">, "success" | "warning" | "neutral"> = {
  not_set_up: "neutral",
  active: "success",
  turned_off_by_zernio: "warning",
  turned_off: "warning",
  elsewhere: "warning",
  missing: "warning",
  unknown: "neutral",
};

function Heading() {
  const t = useTranslations("integrations.webhooks");
  return (
    <div className="grid gap-1.5">
      <h3 id="webhooks-title" className="text-xs text-muted-foreground">
        {t("title")}
      </h3>
      <p className="max-w-prose text-sm text-text-secondary">{t("intro")}</p>
    </div>
  );
}

/** Shown while Zernio is asked for the webhook's state (up to 5 s), so the rest of the page does not wait. */
export function WebhookSectionSkeleton() {
  const t = useTranslations("common");
  return (
    <section aria-labelledby="webhooks-title" className="grid gap-3">
      <Heading />
      {/* The state's shape at its real sizes: the badge line, a fact, then the button row. */}
      <div role="status" className="skeleton-delay grid gap-1.5">
        <span className="sr-only">{t("loading")}</span>
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-5 w-56" />
        <Skeleton className="mt-1.5 h-8 w-40" />
      </div>
    </section>
  );
}

/** Zernio's webhook for this deployment: its state, last event, failed deliveries, and set up / test / remove. */
export function WebhookSection({ panel }: { panel: WebhookPanelView }) {
  const t = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  // Why the last setup from here failed, until the next one succeeds.
  const [reason, setReason] = useState<string | null>(null);
  const [settingUp, startSetUp] = useLongTask();
  const [testing, startTest] = useLongTask();
  const busy = settingUp || testing;
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });

  if (panel.state === "not_public") {
    return (
      <section aria-labelledby="webhooks-title" className="grid gap-3">
        <Heading />
        <p className="max-w-prose text-sm text-text-secondary [overflow-wrap:anywhere]">{t("webhooks.notPublic", { url: new URL(panel.address).origin })}</p>
      </section>
    );
  }

  const state = panel.state;
  const known = state !== "not_set_up";
  const setUp = () =>
    startSetUp(async () => {
      const result = await runLong("setUpWebhook");
      if (!result.ok) {
        setReason(result.error);
        return toast({ title: t("zernio.webhookFailed", { reason: errorText(result.error) }), variant: "error" });
      }
      setReason(null);
      toast({ title: t("webhooks.setUpDone") });
      router.refresh();
    });

  return (
    <section aria-labelledby="webhooks-title" className="grid gap-3">
      <Heading />
      <div className="grid gap-1.5 text-sm">
        <Badge variant={TONE[state]}>{t(`webhooks.state.${state}`)}</Badge>
        {state === "turned_off_by_zernio" && <p className="max-w-prose text-text-secondary">{t("webhooks.turnedOffByZernio")}</p>}
        {state === "elsewhere" && panel.elsewhere && <p className="text-text-secondary [overflow-wrap:anywhere]">{t("webhooks.elsewhere", { url: panel.elsewhere })}</p>}
        {state === "missing" && <p className="text-text-secondary">{t("webhooks.missing")}</p>}
        {state === "unknown" && <p className="max-w-prose text-text-secondary">{t("webhooks.unknown")}</p>}
        {reason && state !== "active" && <p className="max-w-prose text-destructive">{t("webhooks.reason", { reason: errorText(reason) })}</p>}
        {known && (
          <ul className="flex flex-wrap gap-x-6 gap-y-1 text-text-secondary">
            <li>{panel.lastEventAt ? t("webhooks.lastEvent", { time: when(panel.lastEventAt) }) : t("webhooks.noEvents")}</li>
            <li className={panel.failed && panel.failed.count > 0 ? "font-medium text-warning" : undefined}>
              {t("webhooks.failed", {
                count: panel.failed ? `${format.number(panel.failed.count)}${panel.failed.more ? "+" : ""}` : t("webhooks.failedUnknown"),
              })}
            </li>
          </ul>
        )}
        {panel.updatedAt && (
          <p className="text-xs text-muted-foreground">{t("changed", { name: panel.updatedBy ?? t("system"), date: when(panel.updatedAt) })}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {state === "active" ? (
          <Button
            type="button"
            variant="secondary"
            pending={testing}
            disabled={busy}
            onClick={() =>
              startTest(async () => {
                const result = await runLong("sendWebhookTest");
                if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                toast(result.delivered ? { title: t("webhooks.delivered") } : { title: t("webhooks.notDelivered"), variant: "error" });
                router.refresh();
              })
            }
          >
            {t("webhooks.test")}
          </Button>
        ) : (
          <Button type="button" pending={settingUp} disabled={busy} onClick={setUp}>
            {known ? t("webhooks.repair") : t("webhooks.setUp")}
          </Button>
        )}
        {known && (
          <ConfirmRemove
            label={t("webhooks.remove")}
            title={t("webhooks.removeTitle")}
            body={t("webhooks.removeBody")}
            confirm={t("webhooks.remove")}
            disabled={busy}
            onConfirm={async () => {
              const result = await runLong("removeWebhook");
              if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
              setReason(null);
              toast({ title: t("webhooks.removed") });
              router.refresh();
            }}
          />
        )}
      </div>
    </section>
  );
}
