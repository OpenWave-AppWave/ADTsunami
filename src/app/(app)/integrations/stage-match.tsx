"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { FollowedStage, StageMap } from "@/lib/connect/status";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { saveStagesAction } from "./actions";

type Read = Extract<Awaited<ReturnType<typeof runLong<"readStages">>>, { ok: true }>;

/** Which stage of ours each stage of an open deal in Hydrophone means. */
export function StageMatch({ connectionId, stages, disabled }: { connectionId: string; stages: readonly FollowedStage[]; disabled: boolean }) {
  const t = useTranslations("integrations.ocean.stages");
  const errorText = useErrorText("integrations.ocean");
  const toast = useToast();
  const [reading, startReading] = useLongTask();
  const [read, setRead] = useState<Read | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="secondary"
        pending={reading}
        disabled={disabled}
        onClick={() =>
          startReading(async () => {
            const result = await runLong("readStages", connectionId);
            if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
            setRead(result);
            setOpen(true);
          })
        }
      >
        {t("open")}
      </Button>
      {read && open && (
        <AlertDialog open onOpenChange={setOpen}>
          <StageDialog
            connectionId={connectionId}
            read={read}
            stages={stages}
            onDone={() => {
              setOpen(false);
              toast({ title: t("saved") });
            }}
          />
        </AlertDialog>
      )}
    </>
  );
}

function StageDialog({ connectionId, read, stages, onDone }: { connectionId: string; read: Read; stages: readonly FollowedStage[]; onDone: () => void }) {
  const t = useTranslations("integrations.ocean.stages");
  const stageName = useTranslations("leads.stages");
  const errorText = useErrorText("integrations.ocean");
  const [map, setMap] = useState<StageMap>(read.stages);
  const [pending, start] = useLongTask();
  const [error, setError] = useState<string>();
  const options = [{ value: "", label: t("nameOnly") }, ...stages.map((s) => ({ value: s, label: stageName(s) }))];
  const choose = (id: string, value: string) =>
    setMap((now) => {
      const next = { ...now };
      if (value) next[id] = value as FollowedStage;
      else delete next[id];
      return next;
    });
  return (
    <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl!">
      <AlertDialogHeader>
        <AlertDialogTitle>{t("title")}</AlertDialogTitle>
        <AlertDialogDescription>{t("body")}</AlertDialogDescription>
      </AlertDialogHeader>
      <div className="-mx-6 grid content-start gap-6 overflow-y-auto px-6" tabIndex={0} role="region" aria-label={t("title")}>
        {!read.pipelines.length && <p className="text-sm text-text-secondary">{t("none")}</p>}
        {read.pipelines.map((pipeline) => (
          <fieldset key={pipeline.id} className="grid gap-3">
            <legend className="mb-3 text-sm font-medium">{pipeline.name}</legend>
            {pipeline.stages.map((stage) => (
              <div key={stage.id} className="grid items-center gap-1.5 sm:grid-cols-2 sm:gap-4">
                <Label htmlFor={`stage-${stage.id}`} className="font-normal [overflow-wrap:anywhere]">
                  {stage.name}
                </Label>
                <Select id={`stage-${stage.id}`} value={map[stage.id] ?? ""} onValueChange={(value) => choose(stage.id, value)} options={options} />
              </div>
            ))}
          </fieldset>
        ))}
      </div>
      <div className="grid gap-3">
        <FormMessage error={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("cancel")}</AlertDialogCancel>
          <Button
            type="button"
            pending={pending}
            onClick={() =>
              start(async () => {
                setError(undefined);
                const result = await saveStagesAction(connectionId, map);
                if (result.ok) onDone();
                else setError(errorText(result.error));
              })
            }
          >
            {t("save")}
          </Button>
        </AlertDialogFooter>
      </div>
    </AlertDialogContent>
  );
}
