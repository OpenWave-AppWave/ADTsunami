import { Plus } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listBriefs, runwareStatus } from "@/lib/ad-generator/service";
import { requireMember } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("generator"))("title") };
}

export default async function GeneratorPage() {
  await requireMember();
  const [briefs, runware, t, format] = await Promise.all([listBriefs(), runwareStatus(), getTranslations("generator"), getFormatter()]);
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const newBrief = (
    <Link href="/generator/new" className={buttonVariants()}>
      <Plus aria-hidden />
      {t("newBrief")}
    </Link>
  );
  const setup = (
    <Link href="/integrations#runware" className={buttonVariants({ variant: briefs.length ? "secondary" : "default" })}>
      {t("setUpRunware")}
    </Link>
  );

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        description={
          <>
            {t("description")}
            {runware && <span className="block tabular-nums">{t("spent", { spent: usd(runware.monthSpentUsd), budget: usd(runware.budgetUsd) })}</span>}
          </>
        }
        actions={briefs.length > 0 && newBrief}
      />
      {!runware && briefs.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/50 p-4 text-sm text-text-secondary">
          <p>{t("notConfigured")}</p>
          {setup}
        </div>
      )}
      {briefs.length === 0 ? (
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
      ) : (
        <section aria-labelledby="briefs-title" className="glass-dense grid gap-4 rounded-lg p-5">
          <h2 id="briefs-title" className="text-base font-semibold">
            {t("briefs")}
          </h2>
          <Table aria-labelledby="briefs-title">
            <TableHeader>
              <TableRow>
                <TableHead>{t("table.name")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("table.language")}</TableHead>
                <TableHead className="hidden text-right @md:table-cell">{t("table.versions")}</TableHead>
                <TableHead className="hidden text-right @xl:table-cell">{t("table.images")}</TableHead>
                <TableHead>{t("table.updated")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {briefs.map((brief) => (
                <TableRow key={brief.id} className="relative">
                  <TableCell>
                    <div className="max-w-[min(18rem,100cqw_-_12rem)]">
                      {/* The link covers the whole row; the row's other cells hold no controls. */}
                      <Link href={`/generator/${brief.id}`} className="block truncate font-medium after:absolute after:inset-0 hover:underline">
                        {brief.name}
                      </Link>
                      <div className="truncate text-xs text-muted-foreground">{brief.offer}</div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden @xl:table-cell">{t(`languages.${brief.language}`)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @md:table-cell">{format.number(brief.versions)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @xl:table-cell">{format.number(brief.images)}</TableCell>
                  <TableCell className="whitespace-nowrap text-text-secondary">
                    <time dateTime={brief.updatedAt.toISOString()}>{format.dateTime(brief.updatedAt, { dateStyle: "medium", timeStyle: "short" })}</time>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}
