import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Figure, FigureRow } from "@/components/figure";
import { Gauge } from "@/components/gauge";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { errorText } from "@/lib/error-text";
import type { Snapshot } from "@/lib/manager/engine";
import { planDay } from "@/lib/manager/settings";
import { type ManagerAccount, type PlanRow, planRows } from "@/lib/manager/view";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { ChangeControls } from "../campaigns/change-controls";
import { DismissButton, RecomputeButton, TargetForm } from "./plan-controls";

const PHASE_BADGE = { track: "neutral", lose: "warning", print: "success" } as const;
const subhead = "text-xs text-muted-foreground";

/** The plan tab: per account its phase, target, caps, autopilot, focus of the day and the recommendations. */
export async function PlanTab({ accounts, allowed }: { accounts: ManagerAccount[]; allowed: boolean }) {
  const [t, tt, format, { rows, runs }] = await Promise.all([getTranslations("manager"), getTranslations(), getFormatter(), planRows(accounts.map((a) => a.id))]);
  const { date: today } = planDay();
  return accounts.map((a) => {
    const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : format.number(v, { style: "currency", currency: a.currency }));
    const open = rows.filter((r) => r.adAccountId === a.id && r.status === "open");
    const decided = rows.filter((r) => r.adAccountId === a.id && r.status !== "open");
    const run = runs.get(a.id);
    const pilot = a.autopilot;
    const pilotOn = Boolean(pilot?.enabled && allowed && pilot.stoppedOn !== today);
    const pilotState = !allowed
      ? t("autopilot.teamOff")
      : !pilot?.enabled
        ? t("autopilot.off")
        : pilot.stoppedOn === today
          ? t("autopilot.stopped", { reason: errorText(tt, pilot.stopReason ?? "generic", "manager") })
          : t("autopilot.on", { actions: pilot.actions.map((k) => t(`kinds.${k}.short`)).join(", ") });
    const template = (s: Snapshot) => {
      const values = {
        spend: money(s.spend),
        leads: s.leads ?? 0,
        cpl: money(s.cpl),
        target: money(s.target),
        days: s.daysNearBudget ?? 0,
        minutes: s.medianContactMinutes === null || s.medianContactMinutes === undefined ? "—" : format.number(s.medianContactMinutes, { maximumFractionDigits: 0 }),
        count: s.uncontacted ?? s.activeAds ?? 0,
        ctr7: s.ctr7 === null || s.ctr7 === undefined ? "—" : format.number(s.ctr7, { style: "percent", maximumFractionDigits: 2 }),
        ctr30: s.ctr30 === null || s.ctr30 === undefined ? "—" : format.number(s.ctr30, { style: "percent", maximumFractionDigits: 2 }),
        variable: s.variable ? t(`tests.variables.${s.variable}`) : "—",
        weekSpend: money(s.weekSpend),
        weeklyCap: money(s.weeklyCap),
      };
      return s.reasons.map((reason) => t(`reasons.${reason}` as "reasons.no_leads", values)).join(" ");
    };
    const focus = run?.focus ?? (open.length ? t("focus.template", { title: t(`kinds.${open[0].kind}.title`), name: open[0].objectName || a.name }) : t("focus.nothing"));
    const weeklyCap = a.goal?.weeklySpendCap ? Number(a.goal.weeklySpendCap) : null;
    const dailyCap = a.goal?.dailySpendCap ? Number(a.goal.dailySpendCap) : null;
    const over = a.cpl7 !== null && a.target !== null && a.cpl7 > a.target;

    return (
      <Panel
        key={a.id}
        variant="surface"
        aria-labelledby={`plan-${a.id}`}
        title={
          <span id={`plan-${a.id}`} className="break-words">
            {a.name}
          </span>
        }
        action={a.target !== null && <RecomputeButton accountId={a.id} name={a.name} />}
        bodyClassName="grid gap-8"
      >
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-text-secondary">
          <Badge variant={PHASE_BADGE[a.phase]}>{t(`phase.${a.phase}.label`)}</Badge>
          {t(`phase.${a.phase}.help`)}
        </p>

        <FigureRow className="grid-cols-1 @xl/main:grid-cols-3 @3xl/main:grid-cols-3">
          <Figure label={t("header.cpl7")} value={a.cpl7 === null ? null : money(a.cpl7)} tone={a.target === null || a.cpl7 === null ? "neutral" : over ? "bad" : "good"} note={a.target !== null && t("header.target", { target: money(a.target) })} />
          <Figure
            label={t("header.weekSpend")}
            value={money(a.weekSpend)}
            note={
              <span className="grid gap-1.5 pt-0.5">
                {/* Spend against the weekly cap: the bar and the words share the base. */}
                {weeklyCap !== null && <Gauge value={a.weekSpend ?? 0} of={weeklyCap} />}
                <span className="flex flex-wrap gap-x-3">
                  <span>{weeklyCap !== null ? t("header.ofCap", { cap: money(weeklyCap) }) : t("header.noCap")}</span>
                  {dailyCap !== null && <span>{t("header.dailyCap", { daily: money(dailyCap) })}</span>}
                </span>
              </span>
            }
          />
          <div role="group" aria-label={t("header.autopilot")} className="row-span-3 grid min-w-0 grid-rows-subgrid gap-y-1">
            <p className="self-end text-sm text-text-secondary">{t("header.autopilot")}</p>
            {/* Off is a choice, not a problem: neutral, with the way to turn it on. Only a stop today is a warning. */}
            <p className={pilot?.enabled && pilot.stoppedOn === today && allowed ? "self-center text-sm text-warning" : pilotOn ? "self-center text-sm" : "self-center text-sm text-text-secondary"}>
              {pilotState}
              {allowed && !pilot?.enabled && (
                <>
                  {" "}
                  <Link href={`/manager?tab=settings&account=${a.id}#autopilot-${a.id}`} className="text-foreground underline decoration-text-decor underline-offset-4 hover:decoration-current">
                    {t("autopilot.turnOn")}
                    <span className="sr-only">: {a.name}</span>
                  </Link>
                </>
              )}
            </p>
          </div>
        </FigureRow>

        {a.target === null ? (
          <TargetForm account={a} title={t("setTarget.title")} body={a.cpl30 === null ? t("setTarget.noData") : t("setTarget.body", { cpl: money(a.cpl30) })} />
        ) : (
          <>
            <div className="grid max-w-prose gap-1">
              <h3 className={subhead}>{t("focus.title")}</h3>
              <p className="text-sm">{focus}</p>
              {run?.aiError && <p className="text-xs text-text-secondary">{t("focus.aiFailed", { error: errorText(tt, run.aiError, "manager") })}</p>}
            </div>
            {open.length === 0 ? (
              <EmptyState compact headingLevel={3} className="px-0" title={t("empty.title")} description={t("empty.body")} />
            ) : (
              <ol className="grid [&>li+li]:shadow-[inset_0_1px_0_var(--border)]" aria-label={t("listLabel", { name: a.name })}>
                {open.map((r) => (
                  <li key={r.id}>
                    <Recommendation row={r} account={a} explanation={r.explanation ?? template(r.snapshot)} money={money} />
                  </li>
                ))}
              </ol>
            )}
            {decided.length > 0 && (
              <details className="text-sm">
                <summary className="w-fit cursor-pointer text-text-secondary underline-offset-4 hover:text-foreground hover:underline">{t("doneToday", { count: decided.length })}</summary>
                <ul className="mt-3 grid gap-2 text-text-secondary">
                  {decided.map((r) => (
                    <li key={r.id} className="flex flex-wrap gap-x-4 gap-y-0.5">
                      <span className="text-foreground">
                        {t(`kinds.${r.kind}.title`)}
                        {r.objectName && `: ${r.objectName}`}
                      </span>
                      <span>{r.status === "applied" ? t("applied", { name: r.decidedByName ?? tt("changes.autopilot") }) : t("dismissed", { name: r.decidedByName ?? "—" })}</span>
                      {r.dismissReason && <span>{r.dismissReason}</span>}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </Panel>
    );
  });
}

/** One recommendation as a row: what to do, the numbers that justify it, why in words, and the actions. */
async function Recommendation({ row, account, explanation, money }: { row: PlanRow; account: ManagerAccount; explanation: string; money: (v: number | null | undefined) => string }) {
  const [t, tt, format] = await Promise.all([getTranslations("manager"), getTranslations(), getFormatter()]);
  const s = row.snapshot;
  const p = row.proposed;
  const write = p.type === "pause" || p.type === "budget";
  const figures: [string, string][] = [];
  if (s.spend !== undefined) figures.push([t("figures.spend", { days: s.window ?? 7 }), money(s.spend)]);
  if (s.leads !== undefined) figures.push([t("figures.leads"), format.number(s.leads ?? 0)]);
  if (s.cpl !== undefined) figures.push([t("figures.cpl"), money(s.cpl)]);
  if (s.target !== null && write) figures.push([t("figures.target"), money(s.target)]);
  if (p.type === "budget") figures.push([t("figures.budget"), `${money(p.before)} → ${money(p.after)}`]);
  if (s.weekSpend !== undefined) figures.push([t("figures.week"), `${money(s.weekSpend)} / ${money(s.weeklyCap)}`]);
  const title = `${t(`kinds.${row.kind}.title`)}${row.objectName ? `: ${row.objectName}` : ""}`;
  return (
    <article aria-labelledby={`rec-${row.id}`} className="grid gap-x-8 gap-y-3 py-4 @3xl/main:grid-cols-[minmax(0,1fr)_auto]">
      <div className="grid min-w-0 gap-2.5">
        <h4 id={`rec-${row.id}`} className="text-sm font-medium break-words">
          {t(`kinds.${row.kind}.title`)}
          {row.objectName && <span className="font-normal">: {row.objectName}</span>}
        </h4>
        {figures.length > 0 && (
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            {figures.map(([label, value]) => (
              <div key={label} className="grid gap-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="figure text-sm whitespace-nowrap">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="max-w-prose text-sm text-text-secondary">{explanation}</p>
        {row.errorCode && <p className="text-xs text-warning">{t("autopilot.rowError", { error: errorText(tt, row.errorCode, "manager") })}</p>}
        {write && !s.writable && <p className="text-xs text-warning">{t("readOnly")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2 @3xl/main:justify-end @3xl/main:self-start">
        {write && s.writable && (
          <ChangeControls
            type={p.type === "pause" ? "ad" : p.objectType}
            id={row.objectId}
            name={row.objectName}
            currency={account.currency}
            status={p.type === "pause" ? "active" : null}
            budget={p.type === "budget" ? { field: "daily_budget", units: majorToMetaAmount(String(p.before), account.currency)?.toString() ?? "0" } : null}
            recommendation={{ id: row.id, label: t("apply"), ...(p.type === "budget" && { amount: String(p.after) }) }}
          />
        )}
        {p.type === "link" && (
          <Link href={p.href} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            {t("open")}
            <span className="sr-only">: {t(`kinds.${row.kind}.title`)}</span>
          </Link>
        )}
        {write && (
          <Link href={p.type === "pause" ? `/ads/${row.objectId}` : p.objectType === "campaign" ? `/campaigns/${row.objectId}` : `/compare?kind=adset&a=${row.objectId}`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            {t("open")}
            <span className="sr-only">: {row.objectName}</span>
          </Link>
        )}
        <DismissButton id={row.id} title={title} />
      </div>
    </article>
  );
}
