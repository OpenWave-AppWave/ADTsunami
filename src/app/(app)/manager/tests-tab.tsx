import { getFormatter, getTranslations } from "next-intl/server";
import { EmptyState } from "@/components/empty-state";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { Test } from "@/lib/compare-view";
import { VARIABLE_ORDER } from "@/lib/manager/engine";
import { type ManagerAccount, testLog } from "@/lib/manager/view";
import { DecideTest, NewTestForm } from "./test-forms";

/** The test log ("better"): one split test per account per week, the live comparison of running ones, the decision. */
export async function TestsTab({ accounts, variable, preselect }: { accounts: ManagerAccount[]; variable: string; preselect: string }) {
  const [t, format, log] = await Promise.all([getTranslations("manager.tests"), getFormatter(), testLog(accounts.map((a) => a.id))]);
  const verdict = (test: Test | null | undefined, better: "a" | "b" | null) =>
    !test ? "—" : test.verdict === "low" || test.verdict === "none" ? t(`verdict.${test.verdict}`) : t(`verdict.${test.verdict}`, { side: better === "b" ? "B" : "A" });
  return accounts.map((a) => {
    const money = (v: number | null) => (v === null ? "—" : format.number(v, { style: "currency", currency: a.currency }));
    const tests = log.tests.filter((x) => x.adAccountId === a.id);
    const ads = log.ads.filter((x) => x.accountId === a.id);
    const suggestion = log.suggestions[a.id];
    // Plan days ("2026-03-02") as dates in the member's language; noon UTC keeps the day in every time zone.
    const day = (iso: string) => format.dateTime(new Date(`${iso}T12:00:00Z`), { day: "numeric", month: "short" });
    return (
      <Panel
        key={a.id}
        variant="plain"
        aria-labelledby={`tests-${a.id}`}
        title={
          <span id={`tests-${a.id}`} className="break-words">
            {t("title", { name: a.name })}
          </span>
        }
        bodyClassName="grid gap-8"
      >
        {suggestion && <p className="text-sm text-warning">{t("moveOn", { variable: t(`variables.${suggestion}`) })}</p>}
        <NewTestForm
          accountId={a.id}
          ads={ads.map(({ id, name }) => ({ id, name }))}
          defaultVariable={(VARIABLE_ORDER as readonly string[]).includes(variable) && preselect === a.id ? variable : (suggestion ?? "hook")}
        />
        {tests.length === 0 ? (
          <EmptyState compact headingLevel={3} className="px-0" title={t("empty.title")} description={t("empty.body")} />
        ) : (
          <ul className="grid [&>li+li]:shadow-[inset_0_1px_0_var(--border)]">
            {tests.map((x) => {
              const cpl = (s: typeof x.a) => (s.leads && !s.leadsUnknown ? s.spend / s.leads : null);
              const ctr = (s: typeof x.a) => (s.impressions ? s.clicks / s.impressions : null);
              const zSide = (test: Test | null | undefined) => (test?.z ? (test.z > 0 ? "b" : "a") : null);
              return (
                <li key={x.id} className="grid gap-3 py-5 first:pt-0">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <h3 className="text-sm font-medium">{t(`variables.${x.variable}`)}</h3>
                    <Badge variant={x.status === "running" ? "info" : x.status === "won_a" || x.status === "won_b" ? "success" : "neutral"}>{t(`statuses.${x.status}`)}</Badge>
                    <span className="text-xs text-muted-foreground tabular-nums">{t("dates", { from: day(x.startedOn), to: day(x.endsOn) })}</span>
                  </div>
                  <p className="max-w-prose text-sm break-words">{x.hypothesis}</p>
                  {x.status === "running" ? (
                    <>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>{t("columns.ad")}</TableHead>
                            <TableHead className="text-right">{t("columns.spend")}</TableHead>
                            <TableHead className="text-right">{t("columns.leads")}</TableHead>
                            <TableHead className="text-right">{t("columns.cpl")}</TableHead>
                            <TableHead className="text-right">{t("columns.ctr")}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {(["a", "b"] as const).map((side) => (
                            <TableRow key={side}>
                              <TableCell className="max-w-48 truncate">
                                {side.toUpperCase()}: {x[side].name}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">{money(x[side].spend)}</TableCell>
                              <TableCell className="text-right tabular-nums">{x[side].leads}</TableCell>
                              <TableCell className="text-right tabular-nums">{money(cpl(x[side]))}</TableCell>
                              <TableCell className="text-right tabular-nums">{ctr(x[side]) === null ? "—" : format.number(ctr(x[side]) as number, { style: "percent", maximumFractionDigits: 2 })}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                      <p className="text-xs text-text-secondary">
                        {t("significance", { cpl: verdict(x.tests?.cpl, zSide(x.tests?.cpl)), ctr: verdict(x.tests?.ctr, zSide(x.tests?.ctr)) })}
                      </p>
                      {(x.a.leadsUnknown || x.b.leadsUnknown) && <p className="text-xs text-warning">{t("leadsUnknown")}</p>}
                      <DecideTest id={x.id} a={x.a.name} b={x.b.name} />
                    </>
                  ) : (
                    <div className="grid gap-1 text-sm text-text-secondary">
                      <p className="break-words">{t("ads", { a: x.a.name, b: x.b.name })}</p>
                      {x.note && <p className="break-words">{x.note}</p>}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    );
  });
}
