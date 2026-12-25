import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { cn } from "cn";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { hitClass } from "@/components/ui/control";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { AnalysisPanel, ChangeRow } from "@/lib/analysis-panel";

const SHOWN = 6;
const number = "text-right tabular-nums";
const wide = "hidden @xl:table-cell";

/** FR-3: the change of the leads and of their cost as the campaigns' parts, which add up to the last row. */
export async function ChangesPanel({ panel: { account, changes, leadsComplete, tooEarly }, period, className }: { panel: AnalysisPanel; period: URLSearchParams; className?: string }) {
  const [t, format] = await Promise.all([getTranslations("analysis.changes"), getFormatter()]);
  const money = (v: number) => format.number(v, { style: "currency", currency: account.currency });
  const signedMoney = (v: number) => format.number(v, { style: "currency", currency: account.currency, signDisplay: "exceptZero" });
  const signed = (v: number) => format.number(v, { signDisplay: "exceptZero" });
  const view = (campaign?: string) => `/campaigns?${new URLSearchParams([["account", account.id], ...period, ...(campaign ? [["level", "adset"], ["campaign", campaign]] : [])])}`;

  const rows = changes?.rows.slice(0, SHOWN) ?? [];
  const rest = changes?.rows.slice(SHOWN) ?? [];
  const add = (of: (r: ChangeRow) => number) => rest.reduce((all, r) => all + of(r), 0);
  // The bars of a column share one scale.
  const most = (of: (r: ChangeRow) => number) => Math.max(...rows.map((r) => Math.abs(of(r))), Math.abs(add(of)), 0);
  const scale = { leads: most((r) => r.leads.part), cpl: most((r) => r.cpl?.part ?? 0) };
  const hasCost = Boolean(changes?.cpl);

  const fromTo = (before: string, now: string) => (
    <span className="text-xs text-muted-foreground">
      <span aria-hidden>{t("fromTo", { before, now })}</span>
      <span className="sr-only">, {t("fromToWords", { before, now })}</span>
    </span>
  );
  type Part = { leads: number; cpl: { part: number; own: number; moved: number } | null };
  /** One line of the table, twice: on a phone its name and what the cost is made of stand above the numbers, whose row is headed by the name (`plain`) unseen. `under`: from what to what; `bars` off in the total. */
  const line = (key: string, plain: string, name: ReactNode, { leads, cpl }: Part, under: { leads?: ReactNode; cpl?: ReactNode } = {}, bars = true) => {
    const quiet = cn(wide, number, bars && "text-text-secondary");
    const amount = (text: string, value: number, of: keyof typeof scale) => (
      <span className="grid justify-items-end gap-0.5">
        <span>{text}</span>
        {bars && <PartBar value={value} most={scale[of]} good={of === "leads" ? value > 0 : value < 0} />}
        {under[of]}
      </span>
    );
    return (
      <Fragment key={key}>
        <TableRow className="border-0 @xl:hidden">
          <TableCell colSpan={hasCost ? 3 : 2} className="h-auto pt-2.5 pb-0 whitespace-normal">
            {name}
            {cpl && (
              <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-text-secondary">
                {(["own", "moved"] as const).map((of) => (
                  <span key={of}>
                    {t(`columns.${of}`)} {signedMoney(cpl[of])}
                  </span>
                ))}
              </span>
            )}
          </TableCell>
        </TableRow>
        <TableRow>
          <TableHead scope="row" className="h-auto w-full py-1.5 text-sm font-normal whitespace-normal text-foreground @xl:max-w-0">
            <span className="sr-only @xl:hidden">{plain}</span>
            <span className="hidden @xl:block">{name}</span>
          </TableHead>
          <TableCell className={number}>{amount(signed(leads), leads, "leads")}</TableCell>
          {hasCost && (
            <>
              <TableCell className={number}>{cpl ? amount(signedMoney(cpl.part), cpl.part, "cpl") : "—"}</TableCell>
              <TableCell className={quiet}>{cpl ? signedMoney(cpl.own) : "—"}</TableCell>
              <TableCell className={quiet}>{cpl ? signedMoney(cpl.moved) : "—"}</TableCell>
            </>
          )}
        </TableRow>
      </Fragment>
    );
  };
  const cost = (value: number | null) => (value === null ? "—" : money(value));
  const campaign = (r: ChangeRow) => (
    <span className="grid justify-items-start gap-0.5">
      {r.id === null ? (
        t("noCampaign")
      ) : (
        <Link href={view(r.id)} className="line-clamp-2 max-w-full font-medium break-words underline-offset-4 hover:underline">
          {r.name}
        </Link>
      )}
      {r.kind !== "running" && <Badge variant={r.kind === "new" ? "info" : "neutral"} className="h-auto min-h-5 whitespace-normal">{t(`kinds.${r.kind}`)}</Badge>}
      {r.otherGoal && r.id !== null && <Badge variant="neutral">{t("kinds.otherGoal")}</Badge>}
    </span>
  );

  return (
    <Panel
      variant="plain"
      aria-labelledby="panel-changes"
      title={<span id="panel-changes">{t("title")}</span>}
      description={t(!changes ? (tooEarly ? "tooEarly" : "noBefore") : changes.rows.length ? "intro" : "none")}
      action={
        changes &&
        changes.rows.length > 0 && (
          <Link href={view()} className={cn(hitClass, "text-sm text-text-secondary underline decoration-text-decor underline-offset-4 hover:text-foreground")}>
            {t("all")}
          </Link>
        )
      }
      className={className}
      bodyClassName="grid gap-2"
    >
      {changes && changes.rows.length > 0 && (
        <>
          <Table aria-labelledby="panel-changes" containerClassName="glass-dense">
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.campaign")}</TableHead>
                <TableHead className="text-right">{t("columns.leads")}</TableHead>
                {hasCost && (
                  <>
                    <TableHead className="text-right">{t("columns.cpl")}</TableHead>
                    <TableHead className={cn(wide, "text-right")}>{t("columns.own")}</TableHead>
                    <TableHead className={cn(wide, "text-right")}>{t("columns.moved")}</TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) =>
                line(r.id ?? "", (r.id && r.name) || t("noCampaign"), campaign(r), { leads: r.leads.part, cpl: r.cpl }, { leads: fromTo(format.number(r.leads.before), format.number(r.leads.now)), cpl: r.cpl && fromTo(cost(r.cpl.before), cost(r.cpl.now)) }),
              )}
              {rest.length > 0 &&
                line("rest", t("others", { count: rest.length }), t("others", { count: rest.length }), {
                  leads: add((r) => r.leads.part),
                  cpl: hasCost ? { part: add((r) => r.cpl?.part ?? 0), own: add((r) => r.cpl?.own ?? 0), moved: add((r) => r.cpl?.moved ?? 0) } : null,
                })}
            </TableBody>
            <TableFooter className="border-foreground">
              {line(
                "total",
                t(leadsComplete ? "total" : "totalKnown"),
                t(leadsComplete ? "total" : "totalKnown"),
                { leads: changes.leads.change, cpl: changes.cpl && { ...changes.cpl, part: changes.cpl.change } },
                { leads: fromTo(format.number(changes.leads.before), format.number(changes.leads.now)), cpl: changes.cpl && fromTo(cost(changes.cpl.before), cost(changes.cpl.now)) },
                false,
              )}
            </TableFooter>
          </Table>
          <div className="grid max-w-prose gap-1 text-xs text-muted-foreground">
            {!leadsComplete && <p>{t("known")}</p>}
            <p>{t(hasCost ? "legend" : "noCost")}</p>
          </div>
        </>
      )}
    </Panel>
  );
}

/** A part drawn from the middle: to the right it raised the account's figure, to the left it lowered it; the sign beside it says the same. */
function PartBar({ value, most, good }: { value: number; most: number; good: boolean }) {
  const width = most > 0 ? (Math.abs(value) / most) * 50 : 0;
  return (
    <span aria-hidden className="relative block h-1.5 w-20">
      <span className="absolute inset-y-0 left-1/2 w-px bg-input" />
      {value !== 0 && <span className={cn("absolute inset-y-0", good ? "bg-success" : "bg-destructive")} style={{ width: `max(2px, ${width}%)`, [value > 0 ? "left" : "right"]: "50%" }} />}
    </span>
  );
}
