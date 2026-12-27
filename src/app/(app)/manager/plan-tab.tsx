import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/empty-state";
import { Facts } from "@/components/facts";
import { LeadsUnreadNote } from "@/components/leads-unread";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { isUnknown } from "@/lib/ad-change-text";
import { errorText } from "@/lib/error-text";
import { budgetStep } from "@/lib/manager/engine";
import { planDay } from "@/lib/manager/settings";
import { type ManagerAccount, type PlanRow, planRows } from "@/lib/manager/view";
import { majorToMetaAmount } from "@/lib/meta-currency";
import { ChangeControls } from "../campaigns/change-controls";
import { DismissButton, RecomputeButton, TargetForm } from "./plan-controls";

const summaryClass = "w-fit cursor-pointer py-2.5 text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

/** The plan tab: accounts still without a target, then every account's proposals in one list, most money at stake first. */
export async function PlanTab({ accounts, allowed }: { accounts: ManagerAccount[]; allowed: boolean }) {
  const [t, tt, format, { rows, runs }] = await Promise.all([getTranslations("manager"), getTranslations(), getFormatter(), planRows(accounts.map((a) => a.id))]);
  const { date: today } = planDay();
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const several = accounts.length > 1;
  const open = rows.filter((r) => r.status === "open");
  const decided = rows.filter((r) => r.status !== "open");
  // The oldest of the accounts' latest runs: no proposal in the list is older than the line says.
  const made = [...runs.values()].map((r) => r.createdAt).sort((a, b) => a.getTime() - b.getTime())[0];
  const noTarget = accounts.filter((a) => a.target === null);
  const unread = accounts.flatMap((a) => (a.leadsUnread ? [{ ...a, leadsUnread: a.leadsUnread }] : []));
  const notJudged = noTarget.filter((a) => a.average30 === null && !a.leadsUnread && !a.ownMax);
  const aiErrors = [...new Set([...runs.values()].flatMap((r) => r.aiError ?? []))];
  const focus = several ? null : runs.get(accounts[0].id)?.focus;
  // Autopilot pauses single ads only: a whole ad set that loses keeps spending until a member decides.
  const waiting = open.filter((r) => r.kind === "pause_adset" && byId.get(r.adAccountId)?.autopilot?.enabled).length;
  const stopped = accounts.filter((a) => a.autopilot?.enabled && a.autopilot.stoppedOn === today);

  return (
    <>
      {noTarget.length > 0 && (
        <Panel aria-labelledby="plan-targets" title={<span id="plan-targets">{t("setTarget.title")}</span>} bodyClassName="grid gap-5">
          {noTarget.map((a) => (
            <TargetForm
              key={a.id}
              account={a}
              body={a.average30 === null ? t(a.leadsUnread ? "setTarget.leadsUnread" : "setTarget.noData") : t("setTarget.body", { cpl: format.number(a.average30, { style: "currency", currency: a.currency }) })}
            />
          ))}
        </Panel>
      )}
      <Panel
        variant="plain"
        aria-labelledby="plan-summary"
        title={
          <span className="flex flex-wrap items-baseline gap-x-3">
            <span id="plan-summary">{t("summary", { count: open.length, accounts: open.length ? new Set(open.map((r) => r.adAccountId)).size : accounts.length })}</span>
            {made && <span className="text-sm font-normal text-text-secondary">{t("made", { date: format.dateTime(made, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) })}</span>}
          </span>
        }
        action={<RecomputeButton accounts={accounts.map(({ id, name }) => ({ id, name }))} />}
        bodyClassName="grid gap-5"
      >
        {unread.map((a) => (
          <LeadsUnreadNote key={a.id} unread={a.leadsUnread} account={several ? a.name : undefined} />
        ))}
        {waiting > 0 && <p className="text-sm text-warning">{t("autopilot.waiting", { count: waiting })}</p>}
        {!allowed && accounts.some((a) => a.autopilot?.enabled) && <p className="text-sm text-warning">{t("autopilot.teamOff")}</p>}
        {allowed &&
          stopped.map((a) => (
            <p key={a.id} className="text-sm break-words text-warning">
              {several && `${a.name}: `}
              {t("autopilot.stopped", { reason: errorText(tt, a.autopilot?.stopReason ?? "generic", "manager") })}
            </p>
          ))}
        {focus && (
          <p className="max-w-prose text-sm text-text-secondary">
            <span className="font-medium text-foreground">{t("ai.focus")}</span> {focus}
          </p>
        )}
        {aiErrors.map((error) => (
          <p key={error} className="text-sm text-text-secondary">
            {t("ai.failed", { error: errorText(tt, error, "manager") })}
          </p>
        ))}
        {open.length > 0 ? (
          <ol className="grid gap-3" aria-labelledby="plan-summary">
            {open.map((r) => (
              <li key={r.id} className="min-w-0">
                <Proposal row={r} account={byId.get(r.adAccountId) as ManagerAccount} label={several} pilot={allowed} />
              </li>
            ))}
          </ol>
        ) : made ? (
          <EmptyState
            compact
            headingLevel={3}
            className="px-0 py-0"
            title={t("empty.title")}
            description={[t("empty.body", { judged: notJudged.length + unread.length < accounts.length ? "yes" : "no" }), notJudged.length > 0 && t("empty.notJudged", { names: notJudged.map((a) => a.name).join(", ") })].filter(Boolean).join(" ")}
          />
        ) : (
          <EmptyState compact headingLevel={3} className="px-0 py-0" title={t("notMade.title")} description={t("notMade.body")} />
        )}
        {decided.length > 0 && (
          <details className="text-sm">
            <summary className={summaryClass}>{t("doneToday", { count: decided.length })}</summary>
            <ul className="mt-1 grid gap-2 text-text-secondary">
              {decided.map((r) => (
                <li key={r.id} className="flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 [overflow-wrap:anywhere]">
                  <DecidedTitle row={r} />
                  {several && <span>{byId.get(r.adAccountId)?.name}</span>}
                  <span>{r.status === "applied" ? t("applied", { name: r.decidedByName ?? tt("changes.autopilot") }) : t("dismissed", { name: r.decidedByName ?? "—" })}</span>
                  {r.dismissReason && <span>{r.dismissReason}</span>}
                  {r.snapshot.covered?.waiting && <span>{tt("changes.list.insteadOf", { names: r.snapshot.covered.waiting.join(", ") })}</span>}
                </li>
              ))}
            </ul>
          </details>
        )}
      </Panel>
    </>
  );
}

/** What a row proposes, as a verb and its object. */
async function titleOf(row: PlanRow): Promise<string> {
  const [t, format] = await Promise.all([getTranslations("manager"), getFormatter()]);
  const after = row.proposed.type === "budget" ? format.number(row.proposed.after, { style: "currency", currency: row.snapshot.currency, trailingZeroDisplay: "stripIfInteger" }) : "";
  return t(`kinds.${row.kind}.card`, { name: row.objectName, level: row.level, after });
}

async function DecidedTitle({ row }: { row: PlanRow }) {
  return <span className="text-foreground">{await titleOf(row)}</span>;
}

/** One proposal: what to do, why with its numbers, the expected effect, the decision, and the whole snapshot folded. */
async function Proposal({ row, account, label, pilot }: { row: PlanRow; account: ManagerAccount; label: boolean; /** The team lets autopilot act. */ pilot: boolean }) {
  const [t, tt, format, title] = await Promise.all([getTranslations("manager"), getTranslations(), getFormatter(), titleOf(row)]);
  const { snapshot: s, proposed: p, kind } = row;
  const money = (v: number | null | undefined) => (v === null || v === undefined ? "—" : format.number(v, { style: "currency", currency: s.currency }));
  // Estimates are whole units already: no "40.00".
  const round = (v: number) => format.number(v, { style: "currency", currency: s.currency, trailingZeroDisplay: "stripIfInteger" });
  const share = (v: number | null | undefined) => (v === null || v === undefined ? "—" : format.number(v, { style: "percent", maximumFractionDigits: 2 }));
  const minutes = s.medianContactMinutes === null || s.medianContactMinutes === undefined ? "—" : format.number(s.medianContactMinutes, { maximumFractionDigits: 0 });
  const frequency = s.frequency === null || s.frequency === undefined ? "—" : format.number(s.frequency, { maximumFractionDigits: 1 });
  const [cut, policy] = [row.instead?.proposed, pilot ? account.autopilot : null];
  const change = p.type === "pause" || p.type === "resume" || p.type === "budget";

  const why = s.reasons.map((reason) =>
    t(`reasons.${reason}` as "reasons.no_leads", {
      window: s.window ?? 7,
      spend: money(s.spend),
      leads: s.leads ?? 0,
      cpl: money(s.cpl),
      days: s.daysNearBudget ?? 0,
      minutes,
      count: s.uncontacted ?? s.activeAds ?? 0,
      ctr7: share(s.ctr7),
      ctr30: share(s.ctr30),
      variable: s.variable ? t(`tests.variables.${s.variable}`) : "—",
      weekSpend: money(s.weekSpend),
      weeklyCap: money(s.weeklyCap),
      frequency,
      tired: s.tired?.name ?? "—",
    }),
  );
  // Only what was judged by its cost says against what.
  if (s.cpl !== undefined) why.push(s.basis === "average" ? t("basis.average", { cost: money(s.average) }) : s.basis === "campaign" ? t("basis.campaign", { cost: money(s.maxCpl) }) : t("basis.target", { cost: money(s.target) }));

  const e = s.effect;
  const effect =
    e &&
    (e.kind === "leads"
      ? t("effect.leads", { leads: e.leads, cpl: money(e.cpl) })
      : e.kind === "saves"
        ? t("effect.saves", { amount: round(e.amount), kind })
        : t(`effect.${e.kind}`, { amount: round(e.amount) }));

  const link = (href: string, name: string) => (
    <Link href={href} className="underline decoration-text-decor underline-offset-4 hover:decoration-current">
      {name}
    </Link>
  );
  const facts: { key: string; label: ReactNode; value: ReactNode }[] = [];
  const fact = (key: string, value: ReactNode) => facts.push({ key, label: t(`figures.${key}` as "figures.spend"), value });
  if (row.level !== "account") {
    const href = row.level === "ad" ? `/ads/${row.objectId}` : row.level === "campaign" ? `/campaigns/${row.objectId}` : `/campaigns?${new URLSearchParams({ account: account.id, level: "ad", adset: row.objectId })}`;
    fact("object", link(href, row.objectName));
  }
  if (s.tired) fact("tired", link(`/ads/${s.tired.id}`, s.tired.name));
  if (s.window !== undefined) fact("window", t("figures.windowValue", { days: s.window }));
  if (s.spend !== undefined) fact("spend", money(s.spend));
  if (s.leads !== undefined) fact("leads", format.number(s.leads));
  if (s.cpl !== undefined) fact("cpl", money(s.cpl));
  if (s.target !== null) fact("target", money(s.target));
  if (s.maxCpl !== undefined) fact("maxCpl", money(s.maxCpl));
  if (s.average !== undefined) fact("average", money(s.average));
  if (s.deliveryDays !== undefined) fact("deliveryDays", format.number(s.deliveryDays));
  if (s.ads !== undefined) fact("ads", format.number(s.ads));
  if (s.activeAds !== undefined) fact("ads", format.number(s.activeAds));
  if (s.frequency !== undefined) fact("frequency", frequency);
  if (s.budgetBefore !== undefined) fact("budget", `${money(s.budgetBefore)} → ${money(s.budgetAfter)}`);
  if (s.stepPct !== undefined) fact("step", share(s.stepPct / 100));
  if (s.daysNearBudget !== undefined) fact("daysNearBudget", format.number(s.daysNearBudget));
  if (s.budgetsTotal !== undefined) fact("budgetsTotal", money(s.budgetsTotal));
  if (s.dailyCap) fact("dailyCap", money(s.dailyCap));
  if (s.weekSpend !== undefined) fact("week", `${money(s.weekSpend)} / ${money(s.weeklyCap)}`);
  if (s.medianContactMinutes !== undefined) fact("contact", t("figures.contactValue", { minutes }));
  if (s.uncontacted !== undefined) fact("uncontacted", format.number(s.uncontacted));
  if (s.ctr7 !== undefined) fact("ctr7", share(s.ctr7));
  if (s.ctr30 !== undefined) fact("ctr30", share(s.ctr30));
  if (s.variable) fact("variable", t(`tests.variables.${s.variable}`));

  return (
    <article aria-labelledby={`rec-${row.id}`} className="surface-panel grid min-w-0 content-start gap-3 p-4">
      <div className="grid min-w-0 gap-1">
        {label && <p className="text-xs break-words text-muted-foreground">{account.name}</p>}
        <h3 id={`rec-${row.id}`} className="text-base font-medium [overflow-wrap:anywhere]">
          {title}
        </h3>
      </div>
      <div className="grid max-w-prose gap-1.5 text-sm [overflow-wrap:anywhere]">
        <p>{why.join(" ")}</p>
        {effect && (
          <p>
            <span className="font-medium">{t("effect.label")}</span> {effect}
          </p>
        )}
        {row.explanation && (
          <p className="text-text-secondary">
            <span className="font-medium">{t("ai.label")}</span> {row.explanation}
          </p>
        )}
        {row.errorCode && <p className="text-warning">{isUnknown(row.errorCode) ? t("autopilot.rowUnknown") : t("autopilot.rowError", { error: errorText(tt, row.errorCode, "manager") })}</p>}
        {kind === "pause_adset" && account.autopilot?.enabled && <p className="text-warning">{t("autopilot.adsetWaits")}</p>}
        {cut?.type === "budget" && policy?.enabled && policy.actions.includes("cut_budget") && (
          <p className="text-warning">{t("autopilot.mayCut", { level: cut.objectType, after: money(budgetStep(cut.before, Math.min(row.instead?.snapshot.stepPct ?? 0, policy.maxStepPct), -1)) })}</p>
        )}
        {change && !s.writable && <p className="text-warning">{t(account.access === "unavailable" ? "settings.team.waits.connection" : "readOnly")}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {change && s.writable && (
          <ChangeControls
            type={p.objectType}
            id={row.objectId}
            name={row.objectName}
            currency={account.currency}
            status={p.type === "pause" ? "active" : p.type === "resume" ? "paused" : null}
            budget={p.type === "budget" ? { field: "daily_budget", units: majorToMetaAmount(String(p.before), account.currency)?.toString() ?? "0" } : null}
            recommendation={{ id: row.id, label: t("apply"), ...(p.type === "budget" && { amount: String(p.after) }) }}
            size="default"
          />
        )}
        {p.type === "link" && (
          <Link href={p.href} className={buttonVariants()}>
            {t(`kinds.${kind as "fix_rejected"}.go`)}
            <span className="sr-only">: {title}</span>
          </Link>
        )}
        <DismissButton id={row.id} title={title} />
      </div>
      {facts.length > 0 && (
        <details>
          <summary className={summaryClass}>
            {t("details")}
            <span className="sr-only">: {title}</span>
          </summary>
          <Facts items={facts} className="pt-2" />
        </details>
      )}
    </article>
  );
}
