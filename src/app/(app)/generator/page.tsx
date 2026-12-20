import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listBriefs, runwareStatus } from "@/lib/ad-generator/service";
import { requireMember } from "@/lib/session";
import { RunwareSpend } from "./runware-spend";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("generator"))("title") };
}

export default async function GeneratorPage() {
  await requireMember();
  const [briefs, runware, t, format] = await Promise.all([listBriefs(), runwareStatus(), getTranslations("generator"), getFormatter()]);
  const newBrief = (
    <Link href="/generator/new" className={buttonVariants()}>
      {t("newBrief")}
    </Link>
  );
  const setup = (
    <Link href="/integrations#runware" className={buttonVariants({ variant: briefs.length ? "secondary" : "default" })}>
      {t("setUpRunware")}
    </Link>
  );

  if (briefs.length === 0) {
    return (
      <div className="grid gap-10">
        <PageHeader title={t("title")} />
        <EmptyState
          title={t("empty.title")}
          description={runware ? t("empty.body") : `${t("empty.body")} ${t("notConfigured")}`}
          action={
            <>
              {newBrief}
              {!runware && setup}
            </>
          }
        />
      </div>
    );
  }

  return (
    <div className="grid gap-10">
      <div className="grid gap-5">
        <PageHeader title={t("title")} actions={newBrief} />
        {runware ? (
          <RunwareSpend spent={runware.monthSpentUsd} budget={runware.budgetUsd} />
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="text-sm text-text-secondary">{t("notConfigured")}</p>
            {setup}
          </div>
        )}
      </div>

      <Panel variant="plain" aria-labelledby="briefs-title" title={<span id="briefs-title">{t("briefs")}</span>}>
        <Table aria-labelledby="briefs-title">
          <TableHeader>
            <TableRow>
              <TableHead>{t("table.name")}</TableHead>
              <TableHead className="hidden @xl:table-cell">{t("table.language")}</TableHead>
              <TableHead className="hidden text-right @md:table-cell">{t("table.versions")}</TableHead>
              <TableHead className="hidden text-right @xl:table-cell">{t("table.images")}</TableHead>
              <TableHead className="text-right">{t("table.updated")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {briefs.map((brief) => (
              <TableRow key={brief.id} className="relative">
                <TableCell>
                  <div className="max-w-[min(24rem,100cqw_-_12rem)]">
                    {/* The link covers the whole row; the row's other cells hold no controls. */}
                    <Link href={`/generator/${brief.id}`} className="block truncate font-medium underline-offset-4 after:absolute after:inset-0 hover:underline">
                      {brief.name}
                    </Link>
                    <div className="truncate text-xs text-muted-foreground">{brief.offer}</div>
                  </div>
                </TableCell>
                <TableCell className="hidden text-text-secondary @xl:table-cell">{t(`languages.${brief.language}`)}</TableCell>
                <TableCell className="hidden text-right tabular-nums @md:table-cell">{format.number(brief.versions)}</TableCell>
                <TableCell className="hidden text-right tabular-nums @xl:table-cell">{format.number(brief.images)}</TableCell>
                <TableCell className="text-right whitespace-nowrap text-text-secondary tabular-nums">
                  <time dateTime={brief.updatedAt.toISOString()}>{format.dateTime(brief.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</time>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Panel>
    </div>
  );
}
