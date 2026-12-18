"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { runLong } from "@/lib/run-long";
import { useLongTask } from "@/lib/use-long-task";
import { removeOpenRouterKeyAction, setOpenRouterBudgetAction, setOpenRouterModelsAction } from "./actions";
import { ConfirmRemove } from "./meta-form";

type OpenRouterView = { last4: string; sttModel: string; llmModel: string; budgetUsd: number; monthSpentUsd: number; updatedAt: Date; updatedBy: string | null } | null;
const MODEL_PATTERN = "[a-z0-9._\\-]+/[a-z0-9._:\\-]+";

/** OpenRouter: the team's API key (transcripts and summaries of call recordings) and the two models it uses. */
export function OpenRouterSection({ saved, defaults }: { saved: OpenRouterView; defaults: { sttModel: string; llmModel: string } }) {
  const t = useTranslations("integrations.openrouter");
  const tc = useTranslations("integrations");
  const errorText = useErrorText();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const [key, setKey] = useState("");
  const [sttModel, setSttModel] = useState(saved?.sttModel ?? defaults.sttModel);
  const [llmModel, setLlmModel] = useState(saved?.llmModel ?? defaults.llmModel);
  const [keyMessage, setKeyMessage] = useState<{ error?: string; success?: string }>({});
  const [modelMessage, setModelMessage] = useState<{ error?: string; success?: string }>({});
  const [budget, setBudget] = useState(String(saved?.budgetUsd ?? 10));
  const [budgetMessage, setBudgetMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useLongTask();
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });

  return (
    <div className="grid gap-5">
      <div className="grid gap-1.5 text-sm">
        <span className="font-medium">{saved ? t("keyLast4", { last4: saved.last4 }) : t("noKey")}</span>
        {saved && (
          <p className="text-xs text-muted-foreground">
            {tc("changed", { name: saved.updatedBy ?? tc("system"), date: format.dateTime(saved.updatedAt, { dateStyle: "medium", timeStyle: "short" }) })}
          </p>
        )}
      </div>

      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startTransition(async () => {
            setKeyMessage({});
            const result = await runLong("saveOpenRouterKey", key);
            if (!result.ok) return setKeyMessage({ error: errorText(result.error) });
            setKey("");
            setKeyMessage({ success: t("saved") });
            router.refresh();
          });
        }}
      >
        <Field
          id="openrouter-key"
          type="password"
          label={t("fields.key")}
          help={saved ? t("keyHelpSaved") : t("keyHelp")}
          required
          maxLength={500}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          autoComplete="new-password"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" pending={pending} disabled={!key.trim()}>
            {t("save")}
          </Button>
          {saved && (
            <>
              <Button
                type="button"
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  startTransition(async () => {
                    setKeyMessage({});
                    const result = await runLong("testOpenRouterKey");
                    if (!result.ok) return setKeyMessage({ error: errorText(result.error) });
                    setKeyMessage({ success: result.limit === null ? t("testOkNoLimit", { usage: usd(result.usage) }) : t("testOk", { usage: usd(result.usage), limit: usd(result.limit) }) });
                  })
                }
              >
                {t("test")}
              </Button>
              <ConfirmRemove
                label={t("removeKey")}
                title={t("removeKeyTitle")}
                body={t("removeKeyBody")}
                confirm={t("removeKey")}
                disabled={pending}
                onConfirm={async () => {
                  const result = await removeOpenRouterKeyAction();
                  if (!result.ok) return toast({ title: errorText(result.error), variant: "error" });
                  setKeyMessage({});
                  toast({ title: t("keyRemoved") });
                  router.refresh();
                }}
              />
            </>
          )}
        </div>
        <FormMessage error={keyMessage.error} success={keyMessage.success} />
      </form>

      {saved && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              setModelMessage({});
              const result = await setOpenRouterModelsAction(sttModel, llmModel);
              if (!result.ok) return setModelMessage({ error: errorText(result.error) });
              setModelMessage({ success: t("modelsSaved") });
              router.refresh();
            });
          }}
        >
          <div className="grid gap-4 @xl/main:grid-cols-2 *:min-w-0">
            <Field id="openrouter-stt" label={t("fields.sttModel")} help={t("sttHelp", { model: defaults.sttModel })} required maxLength={100} pattern={MODEL_PATTERN} value={sttModel} onChange={(e) => setSttModel(e.target.value)} spellCheck={false} autoCapitalize="none" />
            <Field id="openrouter-llm" label={t("fields.llmModel")} help={t("llmHelp", { model: defaults.llmModel })} required maxLength={100} pattern={MODEL_PATTERN} value={llmModel} onChange={(e) => setLlmModel(e.target.value)} spellCheck={false} autoCapitalize="none" />
          </div>
          <div>
            <Button type="submit" variant="secondary" pending={pending}>
              {t("saveModels")}
            </Button>
          </div>
          <FormMessage error={modelMessage.error} success={modelMessage.success} />
        </form>
      )}

      {saved && (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              setBudgetMessage({});
              const result = await setOpenRouterBudgetAction(Number(budget));
              if (!result.ok) return setBudgetMessage({ error: errorText(result.error) });
              setBudgetMessage({ success: t("budgetSaved") });
              router.refresh();
            });
          }}
        >
          <p className="text-sm text-text-secondary tabular-nums">{t("spent", { spent: usd(saved.monthSpentUsd), budget: usd(saved.budgetUsd) })}</p>
          <Field id="openrouter-budget" type="number" inputMode="decimal" min={0} max={10000} step="0.01" label={t("fields.budget")} help={t("budgetHelp")} required value={budget} onChange={(e) => setBudget(e.target.value)} />
          <div>
            <Button type="submit" variant="secondary" pending={pending}>
              {t("saveBudget")}
            </Button>
          </div>
          <FormMessage error={budgetMessage.error} success={budgetMessage.success} />
        </form>
      )}
    </div>
  );
}
