import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AutoRefresh } from "@/components/auto-refresh";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listReports } from "@/lib/reports";
import { requireMember } from "@/lib/session";
import { AnalysisTabs } from "../frame";
import { DeleteReport } from "./controls";
import { rangeOf, STATE_TONE } from "./view";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations();
  return { title: `${t("analysis.title")}: ${t("reports.list")}` };
}

/** Every PDF report of the team, the newest first (feature 028). */
export default async function ReportsPage() {
  await requireMember();
  const [reports, t, analysis, format] = await Promise.all([listReports(), getTranslations("reports"), getTranslations("analysis"), getFormatter()]);
  const create = (
    <Link href="/analysis/reports/new" className={buttonVariants()}>
      {t("newTitle")}
    </Link>
  );
  return (
    <div className="grid grid-cols-1 gap-5">
      <PageHeader title={analysis("title")} actions={reports.length > 0 && create} />
      <AnalysisTabs tab="reports" />
      {reports.some((r) => r.state === "waiting" || r.state === "making") && <AutoRefresh everyMs={3000} />}
      {reports.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.body")} action={create} />
      ) : (
        <Table aria-label={t("list")} containerClassName="glass-dense">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.report")}</TableHead>
              <TableHead className="hidden @2xl/main:table-cell">{t("columns.template")}</TableHead>
              <TableHead className="hidden @3xl/main:table-cell">{t("columns.author")}</TableHead>
              <TableHead className="hidden @2xl/main:table-cell">{t("columns.created")}</TableHead>
              <TableHead>{t("columns.state")}</TableHead>
              <TableHead className="hidden text-right @xl/main:table-cell">{t("columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {reports.map(({ lost, ...row }) => {
              const r = { ...row, state: lost ? ("expired" as const) : row.state };
              const range = rangeOf(format, r);
              const name = `${r.accountName}, ${range}`;
              const created = format.dateTime(r.createdAt, { dateStyle: "medium", timeStyle: "short" });
              const actions = (
                <>
                  {r.state === "ready" && (
                    <a href={`/api/reports/${r.id}/file`} aria-label={t("downloadNamed", { name })} className={buttonVariants({ variant: "secondary", size: "sm" })}>
                      {t("download")}
                    </a>
                  )}
                  <DeleteReport id={r.id} name={name} />
                </>
              );
              return (
                <TableRow key={r.id}>
                  <TableCell className="w-full py-2.5 whitespace-normal">
                    <Link href={`/analysis/reports/${r.id}`} className="font-medium [overflow-wrap:anywhere] underline-offset-4 hover:underline">
                      {r.accountName}
                    </Link>
                    <div className="text-text-secondary">{range}</div>
                    <div className="text-xs text-muted-foreground @2xl/main:hidden">
                      {t(`templates.${r.template}`)}, {created}
                    </div>
                    <div className="text-xs text-muted-foreground @3xl/main:hidden">{r.author}</div>
                    <div className="mt-2 flex flex-wrap gap-2 @xl/main:hidden">{actions}</div>
                  </TableCell>
                  <TableCell className="hidden @2xl/main:table-cell">{t(`templates.${r.template}`)}</TableCell>
                  <TableCell className="hidden text-text-secondary @3xl/main:table-cell">{r.author}</TableCell>
                  <TableCell className="hidden text-text-secondary @2xl/main:table-cell">{created}</TableCell>
                  <TableCell className={cn("align-top @xl/main:align-middle", "py-2.5")}>
                    <Badge variant={STATE_TONE[r.state]}>{t(`states.${r.state}`)}</Badge>
                  </TableCell>
                  <TableCell className="hidden @xl/main:table-cell">
                    <div className="flex justify-end gap-2">{actions}</div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <p className="text-xs text-muted-foreground">
        {t.rich("look", {
          link: (chunks) => (
            <Link href="/integrations#reports" className="underline underline-offset-4 hover:text-foreground">
              {chunks}
            </Link>
          ),
        })}
      </p>
    </div>
  );
}
