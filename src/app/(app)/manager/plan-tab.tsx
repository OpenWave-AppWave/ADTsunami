import { ExternalLink } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { errorText } from "@/lib/error-text";
import type { Snapshot } from "@/lib/manager/engine";
import { planDay } from "@/lib/manager/settings";
import { type ManagerAccount, type PlanRow, planRows } from "@/lib/manager/view";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { ChangeControls } from "../campaigns/change-controls";
import { DismissButton, RecomputeButton } from "./plan-controls";

const PHASE_BADGE = { track: "neutral", lose: "warning", print: "success" } as const;

/** The plan tab: per account its phase, target, caps, autopilot, focus of the day and the recommendation cards. */
export async function PlanTab({ accounts, allowed }: { accounts: ManagerAccount[]; allowed: boolean }) {
  const [t, tt, format, { rows, runs }] = await Promise.all([getTranslations("manager"), getTranslations(), getFormatter(), planRows(accounts.map((a) => a.id))]);
  const { date: today } = planDay();
  return accounts.map((a) => {
    const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : format.number(v, { style: "currency", currency: a.currency }));
    const open = rows.filter((r) => r.adAccountId === a.id && r.status === "open");
    const decided = rows.filter((r) => r.adAccountId === a.id && r.status !== "open");
    const run = runs.get(a.id);
    const pilot = a.autopilot;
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

    return (
      <section key={a.id} aria-labelledby={`plan-${a.id}`} className="glass-dense grid gap-4 rounded-lg p-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid min-w-0 gap-1.5">
            <h2 id={`plan-${a.id}`} className="text-base font-semibold break-words">
              {a.name}
            </h2>
            <p className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              <Badge variant={PHASE_BADGE[a.phase]}>{t(`phase.${a.phase}.label`)}</Badge>
              {t(`phase.${a.phase}.help`)}
            </p>
          </div>
          {a.target !== null && <RecomputeButton accountId={a.id} name={a.name} />}
        </header>

        <dl className="grid gap-x-6 gap-y-2 text-sm @xl/main:grid-cols-3">
          <div className="grid gap-0.5">
            <dt className="text-xs text-text-secondary">{t("header.cpl")}</dt>
            <dd className="tabular-nums">{t("header.cplValue", { cpl: money(a.cpl7), target: money(a.target) })}</dd>
          </div>
          <div className="grid gap-0.5">
            <dt className="text-xs text-text-secondary">{t("header.week")}</dt>
            <dd className="tabular-nums">
              {t("header.weekValue", { spend: money(a.weekSpend), cap: money(a.goal?.weeklySpendCap ? Number(a.goal.weeklySpendCap) : null), daily: money(a.goal?.dailySpendCap ? Number(a.goal.dailySpendCap) : null) })}
            </dd>
          </div>
          <div className="grid gap-0.5">
            <dt className="text-xs text-text-secondary">{t("header.autopilot")}</dt>
            <dd className={pilot?.enabled && allowed && pilot.stoppedOn !== today ? "" : "font-medium text-warning"}>{pilotState}</dd>
          </div>
        </dl>

        {a.target === null ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("setTarget.title")}
            description={a.cpl30 === null ? t("setTarget.noData") : t("setTarget.body", { cpl: money(a.cpl30) })}
            action={
              <Link href={`/manager?tab=settings&account=${a.id}#goal-${a.id}`} className={buttonVariants({ size: "sm" })}>
                {t("setTarget.action")}
              </Link>
            }
          />
        ) : (
          <>
            <div className="grid gap-1 rounded-md bg-brand/6 p-3">
              <h3 className="text-sm font-semibold">{t("focus.title")}</h3>
              <p className="text-sm">{focus}</p>
              {run?.aiError && <p className="text-xs text-text-secondary">{t("focus.aiFailed", { error: errorText(tt, run.aiError, "manager") })}</p>}
            </div>
            {open.length === 0 ? (
              <EmptyState compact headingLevel={3} title={t("empty.title")} description={t("empty.body")} />
            ) : (
              <ol className="grid gap-3" aria-label={t("listLabel", { name: a.name })}>
                {open.map((r) => (
                  <li key={r.id}>
                    <Card row={r} account={a} explanation={r.explanation ?? template(r.snapshot)} money={money} />
                  </li>
                ))}
              </ol>
            )}
            {decided.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">{t("doneToday", { count: decided.length })}</summary>
                <ul className="mt-2 grid gap-1 text-text-secondary">
                  {decided.map((r) => (
                    <li key={r.id}>
                      {t(`kinds.${r.kind}.title`)}
                      {r.objectName && `: ${r.objectName}`} · {r.status === "applied" ? t("applied", { name: r.decidedByName ?? tt("changes.autopilot") }) : t("dismissed", { name: r.decidedByName ?? "—" })}
                      {r.dismissReason && ` · ${r.dismissReason}`}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>
    );
  });
}

async function Card({ row, account, explanation, money }: { row: PlanRow; account: ManagerAccount; explanation: string; money: (v: number | null | undefined) => string }) {
  const [t, tt] = await Promise.all([getTranslations("manager"), getTranslations()]);
  const s = row.snapshot;
  const p = row.proposed;
  const write = p.type === "pause" || p.type === "budget";
  const figures: [string, string][] = [];
  if (s.spend !== undefined) figures.push([t("figures.spend", { days: s.window ?? 7 }), money(s.spend)]);
  if (s.leads !== undefined) figures.push([t("figures.leads"), String(s.leads)]);
  if (s.cpl !== undefined) figures.push([t("figures.cpl"), money(s.cpl)]);
  if (s.target !== null && write) figures.push([t("figures.target"), money(s.target)]);
  if (p.type === "budget") figures.push([t("figures.budget"), `${money(p.before)} → ${money(p.after)}`]);
  if (s.weekSpend !== undefined) figures.push([t("figures.week"), `${money(s.weekSpend)} / ${money(s.weeklyCap)}`]);
  return (
    <article aria-labelledby={`rec-${row.id}`} className="grid gap-2 rounded-md border border-border p-4">
      <h4 id={`rec-${row.id}`} className="text-sm font-semibold break-words">
        {t(`kinds.${row.kind}.title`)}
        {row.objectName && <span className="font-normal">: {row.objectName}</span>}
      </h4>
      {figures.length > 0 && (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          {figures.map(([label, value]) => (
            <div key={label} className="flex gap-1.5">
              <dt className="text-text-secondary">{label}</dt>
              <dd className="tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="text-sm">{explanation}</p>
      {row.errorCode && <p className="text-xs text-warning">{t("autopilot.rowError", { error: errorText(tt, row.errorCode, "manager") })}</p>}
      {write && !s.writable && <p className="text-xs text-warning">{t("readOnly")}</p>}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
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
            <ExternalLink aria-hidden />
            {t("open")}
            <span className="sr-only">: {t(`kinds.${row.kind}.title`)}</span>
          </Link>
        )}
        {write && (
          <Link href={p.type === "pause" ? `/ads/${row.objectId}` : p.objectType === "campaign" ? `/campaigns/${row.objectId}` : `/compare?kind=adset&a=${row.objectId}`} className={buttonVariants({ variant: "outline", size: "sm" })}>
            {t("open")}
            <span className="sr-only">: {row.objectName}</span>
          </Link>
        )}
        <DismissButton id={row.id} title={`${t(`kinds.${row.kind}.title`)}${row.objectName ? `: ${row.objectName}` : ""}`} />
      </div>
    </article>
  );
}
