"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "cn";
import { Field } from "@/components/field";
import { MailOff } from "@/components/mail-off";
import { TideProgress } from "@/components/tide-progress";
import { useToast } from "@/components/toast";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { hitClass } from "@/components/ui/control";
import { useErrorText } from "@/lib/error-text";
import { maxCpl } from "@/lib/max-cpl";
import { useLongTask } from "@/lib/use-long-task";
import type { Result } from "@/lib/team";
import { switchRuleOffAction } from "../alerts/actions";
import { RemoveQuestion } from "../integrations/meta-form";
import { campaignGoalAction, removeCampaignGoalAction, saveCampaignGoalAction } from "./actions";

type DialogProps = { id: string; name: string; currency: string; open: boolean; onClose: () => void; opener: HTMLElement | null };

// Two decimals, as they are stored. "5,000" is a thousand to one member and five to another, so it is no number here.
const parse = (v: string) => {
  const plain = v.replace(/\s/g, "");
  return /^\d+([.,]\d{1,2})?$/.test(plain) ? Number(plain.replace(",", ".")) : NaN;
};
const FIELDS = ["customerValue", "marketingPct", "closeRate"] as const;
const inRange = (key: (typeof FIELDS)[number], v: number) => (key === "customerValue" ? v > 0 && v <= 1e9 : v >= 0.01 && v <= 100);

/** The most a lead of one campaign may cost (feature 025), worked out while its three numbers are typed. */
export function MaxCplDialog({ id, name, currency, open, onClose, opener }: DialogProps) {
  const t = useTranslations("campaigns.maxCpl");
  const common = useTranslations("common");
  const errorText = useErrorText();
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof campaignGoalAction>> | null>(null);
  const [values, setValues] = useState({ customerValue: "", marketingPct: "", closeRate: "" });
  const [notify, setNotify] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useLongTask();
  // Read again when what a question said no longer holds.
  const [round, setRound] = useState(0);
  // The question about removing it takes the form's place; false once it was answered with "Cancel".
  const [asking, setAsking] = useState<boolean | null>(null);

  useEffect(() => {
    let stale = false;
    campaignGoalAction(id).then(
      (r) => {
        if (stale) return;
        setLoaded(r);
        if (!r.ok) return setError(r.error);
        if (!r.goal) return;
        setValues({ customerValue: String(r.goal.customerValue), marketingPct: String(r.goal.marketingPct), closeRate: String(r.goal.closeRate) });
        setNotify(r.goal.notify || r.byHand.includes(r.goal.maxCpl));
      },
      () => !stale && setError("network"),
    );
    return () => {
      stale = true;
    };
  }, [id, round]);

  const ready = loaded?.ok ? loaded : null;
  const [customerValue, marketingPct, closeRate] = FIELDS.map((key) => parse(values[key]));
  const complete = FIELDS.every((key) => inRange(key, parse(values[key])));
  const max = complete ? maxCpl(customerValue, marketingPct, closeRate) : 0;
  // At this limit a rule made in Alerts already tells the team: only there it is changed, also where the limit's own one is on too.
  const byHand = Boolean(ready?.byHand.includes(max));
  const both = byHand && Boolean(ready?.goal?.notify && max === ready.goal.maxCpl);
  const money = (v: number) => format.number(v, { style: "currency", currency });
  const percent = (v: number) => format.number(v / 100, { style: "percent", maximumFractionDigits: 2 });

  const send = async (action: Promise<Result>, done: "saved" | "removed" | "switchedOff") => {
    setError(null);
    const result = await action.catch(() => ({ ok: false as const, error: "network" }));
    if (!result.ok) {
      setError(result.error);
      if (done !== "saved") setRound((n) => n + 1);
      setAsking(false);
      return;
    }
    toast({ title: t(done, { name }) });
    onClose();
    router.refresh();
  };
  // Once it is done the dialog fades out with its buttons still there.
  const press = (task: () => Promise<void>) => () => open && start(task);
  const goal = ready?.goal;
  const own = goal?.rule ?? null;
  const help = {
    customerValue: t("help.customerValue"),
    marketingPct: t("help.marketingPct"),
    closeRate: ready?.won ? t(`won.${ready.won.from}`, { rate: percent(ready.won.rate) }) : t("help.closeRate"),
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && !pending && (asking ? setAsking(false) : onClose())}>
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          opener?.focus();
        }}
      >
        {asking && goal ? (
          <RemoveQuestion
            title={t("removeTitle", { name })}
            body={
              <span className="grid gap-2">
                <span>{t("removeBody")}</span>
                {own && own.alerts > 0 && <span>{t("removeHistory", { count: own.alerts })}</span>}
                {ready.byHand.includes(goal.maxCpl) && <span>{t("removeByHand")}</span>}
                {own && goal.notify && <span>{t("switchOffInstead", { count: own.alerts })}</span>}
              </span>
            }
            confirm={t("remove")}
            instead={own && goal.notify ? { label: t("switchOff"), onPress: press(() => send(switchRuleOffAction(own.id, own.at), "switchedOff")) } : undefined}
            pending={pending}
            cancel={
              <Button type="button" variant="secondary" autoFocus disabled={pending} onClick={() => setAsking(false)}>
                {common("cancel")}
              </Button>
            }
            onConfirm={press(() => send(removeCampaignGoalAction(id, { at: goal.at, rule: own && { at: own.at, alerts: own.alerts } }), "removed"))}
          />
        ) : (
          <form
            className="grid min-w-0 gap-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (max > 0 && ready && !pending) start(() => send(saveCampaignGoalAction(id, { customerValue, marketingPct, closeRate, notify: notify || byHand }), "saved"));
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("title", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("description")}</AlertDialogDescription>
            </AlertDialogHeader>
            <TideProgress active={loaded === null && !error} label={t("reading")} />
            {ready && (
              <>
                {FIELDS.map((key) => (
                  <Field
                    key={key}
                    id={`max-cpl-${id}-${key}`}
                    label={t(`fields.${key}`, { currency })}
                    help={help[key]}
                    error={values[key].trim() !== "" && !inRange(key, parse(values[key])) ? t(key === "customerValue" ? "amountInvalid" : "percentInvalid") : undefined}
                    inputMode="decimal"
                    autoComplete="off"
                    maxLength={20}
                    disabled={pending}
                    value={values[key]}
                    onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
                  />
                ))}
                <div aria-live="polite" className="grid gap-0.5">
                  <p className="text-xs text-text-secondary">{t("result")}</p>
                  <p className="figure text-2xl">{max > 0 ? money(max) : "—"}</p>
                  <p className="figure text-xs text-muted-foreground">{max > 0 ? t("formula", { value: money(customerValue), share: percent(marketingPct), rate: percent(closeRate) }) : t(complete ? "tooSmall" : "fill")}</p>
                </div>
                <label className={cn("flex cursor-pointer items-start gap-3 text-sm", byHand && "cursor-not-allowed")}>
                  {/* Locked, yet within reach of the keyboard: the label read out with it says why. */}
                  <Checkbox className={cn("mt-0.5", byHand && "cursor-not-allowed checked:bg-disabled")} checked={notify || byHand} disabled={pending} aria-disabled={byHand || undefined} onChange={(e) => !byHand && setNotify(e.target.checked)} />
                  <span className="grid gap-0.5">
                    {t("notify")}
                    <span className="text-xs text-muted-foreground">{t(both ? "notifyBoth" : byHand ? "notifyByHand" : "notifyHelp")}</span>
                  </span>
                </label>
                {ready.mailOff && (notify || byHand) && <MailOff />}
              </>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {errorText(error)}
              </p>
            )}
            <AlertDialogFooter>
              {goal && (
                <Button type="button" variant="ghost" className="sm:mr-auto" disabled={pending} autoFocus={asking === false} onClick={() => setAsking(true)}>
                  {t("remove")}
                </Button>
              )}
              <AlertDialogCancel type="button" disabled={pending}>
                {common("cancel")}
              </AlertDialogCancel>
              <Button type="submit" pending={pending} disabled={!ready || !(max > 0)}>
                {t("save")}
              </Button>
            </AlertDialogFooter>
          </form>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A campaign's maximum as a button to its dialog; "set" where there is none. */
export function MaxCplButton({ id, name, currency, value }: { id: string; name: string; currency: string; value: number | null }) {
  const t = useTranslations("campaigns.maxCpl");
  const format = useFormatter();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  // `run` makes each opening a new dialog; the last one stays mounted while it fades out.
  const [dialog, setDialog] = useState({ run: 0, open: false });
  return (
    <>
      <button
        ref={setButton}
        type="button"
        aria-haspopup="dialog"
        onClick={() => setDialog((d) => ({ run: d.run + 1, open: true }))}
        className={cn(hitClass, "min-h-6 underline decoration-text-decor underline-offset-4 hover:decoration-current", value === null && "text-text-secondary")}
      >
        {value === null ? t("set") : format.number(value, { style: "currency", currency })}
        <span className="sr-only">
          , {t("menu")}: {name}
        </span>
      </button>
      {dialog.run > 0 && <MaxCplDialog key={dialog.run} id={id} name={name} currency={currency} open={dialog.open} onClose={() => setDialog((d) => ({ ...d, open: false }))} opener={button} />}
    </>
  );
}
