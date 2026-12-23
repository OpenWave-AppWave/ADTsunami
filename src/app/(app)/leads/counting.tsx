"use client";

import { ChartColumn, CircleSlash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useToast } from "@/components/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import { setCountedAction } from "./actions";

/** Takes leads out of the statistics or puts them back; the toast offers the way back for the ones it changed. */
export function useCounting() {
  const t = useTranslations("leads.counting");
  const errorText = useErrorText();
  const toast = useToast();
  const [pending, start] = useLongTask();
  const run = (ids: string[], counted: boolean, done?: () => void, undoing = false) =>
    start(async () => {
      const result = await setCountedAction(ids, counted);
      if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
      toast({ title: t(counted ? "back" : "out", { count: result.ids.length }), undo: undoing || !result.ids.length ? undefined : () => run(result.ids, !counted, undefined, true) });
      done?.();
    });
  return [pending, run] as const;
}

export function NotCountedBadge() {
  return <Badge variant="neutral">{useTranslations("leads.counting")("badge")}</Badge>;
}

/** The lead page: whether the lead counts, what taking it out changes, and the switch. */
export function CountingControl({ id, excluded }: { id: string; excluded: boolean }) {
  const t = useTranslations("leads.counting");
  const [pending, run] = useCounting();
  return (
    <div className="grid justify-items-start gap-3 text-sm">
      {excluded && <NotCountedBadge />}
      <p className="text-text-secondary">{t(excluded ? "excludedBody" : "countedBody")}</p>
      <Button type="button" variant="secondary" pending={pending} onClick={() => run([id], excluded)}>
        {t(excluded ? "putBack" : "takeOut")}
      </Button>
    </div>
  );
}

/** The same switch for one row of the list; above the link that covers the row. */
export function CountingRowButton({ id, name, excluded }: { id: string; name: string; excluded: boolean }) {
  const t = useTranslations("leads.counting");
  const [pending, run] = useCounting();
  const label = t(excluded ? "putBack" : "takeOut");
  const Icon = excluded ? ChartColumn : CircleSlash2;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="relative z-[1]" pending={pending} aria-label={t("named", { action: label, name })} onClick={() => run([id], excluded)}>
          <Icon aria-hidden strokeWidth={1.5} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
