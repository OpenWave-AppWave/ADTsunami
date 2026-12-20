import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ALERT_CHANNELS, ALERT_KINDS, ALERT_WINDOWS } from "@/db/schema";
import { alertFigures } from "@/lib/alert-messages";
import { DEFAULT_THRESHOLDS } from "@/lib/alert-rules";
import { type AlertRow, alertScopes, alertsOverview, listRules, type RuleRow } from "@/lib/alerts";
import { requireMember } from "@/lib/session";
import { DeleteRuleButton, RuleForm, type RuleValues, SnoozeButton } from "./alert-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("alerts"))("title") };
}

type SearchParams = Record<string, string | string[] | undefined>;

export default async function AlertsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  await requireMember();
  const params = await searchParams;
  const [overview, rules, scopes, t, tt, format] = await Promise.all([alertsOverview(), listRules(), alertScopes(), getTranslations("alerts"), getTranslations(), getFormatter()]);
  const now = new Date();
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  const figures = (a: AlertRow) => alertFigures(a, format, (value) => t("times", { value }));
  const subject = (a: AlertRow) => {
    const label = t(a.subjectType === "account" ? "scope.account" : "scope.campaign", { name: a.subjectName });
    return a.accountId ? (
      <Link href={`/accounts/${a.accountId}`} className="font-medium underline underline-offset-2">
        {label}
      </Link>
    ) : (
      label
    );
  };
  const ruleName = (r: RuleRow) => t(`kinds.${r.kind}.name`);
  const ruleThreshold = (r: RuleRow) => {
    if (r.kind === "frequency_above") return t("times", { value: format.number(r.threshold, { maximumFractionDigits: 2 }) });
    if (r.kind === "budget_ending") return format.number(r.threshold / 100, { style: "percent", maximumFractionDigits: 1 });
    return r.currency ? format.number(r.threshold, { style: "currency", currency: r.currency }) : t("rules.inAccountCurrency", { value: format.number(r.threshold, { maximumFractionDigits: 2 }) });
  };
  const ruleScope = (r: RuleRow) => (r.campaignName ? t("scope.campaign", { name: r.campaignName }) : r.accountName ? t("scope.account", { name: r.accountName }) : t("scope.all"));
  const editing = typeof params.edit === "string" ? rules.find((r) => r.id === params.edit) : undefined;
  const edited: RuleValues | undefined = editing && {
    id: editing.id,
    kind: editing.kind,
    scope: editing.scopeCampaignId ? `campaign:${editing.scopeCampaignId}` : editing.scopeAccountId ? `account:${editing.scopeAccountId}` : "all",
    threshold: editing.threshold,
    windowDays: editing.windowDays,
    channels: editing.channels,
    active: editing.active,
  };
  const accountNames = new Map(scopes.accounts.map((a) => [a.id, a.name]));

  return (
    <div className="grid gap-10">
      <PageHeader title={t("title")} />

      <Section id="open" title={t("open.title")}>
        {overview.open.length === 0 ? (
          <EmptyState headingLevel={3} title={t("open.emptyTitle")} description={t("open.emptyBody")} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("open.rule")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("open.subject")}</TableHead>
                <TableHead className="text-right">{t("open.value")}</TableHead>
                <TableHead className="hidden text-right @xl:table-cell">{t("open.threshold")}</TableHead>
                <TableHead className="hidden @2xl:table-cell">{t("open.since")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("open.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.open.map((a) => {
                const f = figures(a);
                const snoozed = a.snoozedUntil && a.snoozedUntil > now;
                return (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      <div className="max-w-[min(16rem,100cqw_-_14rem)] min-w-16 *:block *:truncate">
                        <span>{t(`kinds.${a.kind}.name`)}</span>
                        <span className="text-xs font-normal @md:hidden">{subject(a)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden @md:table-cell">{subject(a)}</TableCell>
                    <TableCell className="text-right text-destructive tabular-nums">{f.value}</TableCell>
                    <TableCell className="hidden text-right tabular-nums text-text-secondary @xl:table-cell">{f.threshold}</TableCell>
                    <TableCell className="hidden whitespace-nowrap @2xl:table-cell">{when(a.openedAt)}</TableCell>
                    <TableCell className="text-right">
                      {snoozed ? (
                        <Badge variant="neutral">{t("open.snoozed", { time: when(a.snoozedUntil as Date) })}</Badge>
                      ) : (
                        <SnoozeButton id={a.id} label={t("open.snoozeLabel", { rule: t(`kinds.${a.kind}.name`), subject: a.subjectName })} />
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>

      <Section id="rules" title={t("rules.title")} intro={t("rules.intro")} bodyClassName="grid items-start gap-x-10 gap-y-8 @5xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        {rules.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("rules.empty")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("rules.kind")}</TableHead>
                <TableHead className="hidden @xl:table-cell">{t("rules.scope")}</TableHead>
                <TableHead className="hidden text-right @md:table-cell">{t("rules.threshold")}</TableHead>
                <TableHead className="hidden @2xl:table-cell">{t("rules.window")}</TableHead>
                <TableHead className="hidden @3xl:table-cell">{t("rules.channels")}</TableHead>
                <TableHead className="hidden @sm:table-cell">{t("rules.status")}</TableHead>
                <TableHead>
                  <span className="sr-only">{t("rules.actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.map((r) => (
                <TableRow key={r.id} aria-current={r.id === editing?.id ? "true" : undefined} data-state={r.id === editing?.id ? "selected" : undefined}>
                  <TableCell className="font-medium">
                    <span className="block max-w-[min(16rem,100cqw_-_12rem)] min-w-16 truncate">{ruleName(r)}</span>
                  </TableCell>
                  <TableCell className="hidden @xl:table-cell">{ruleScope(r)}</TableCell>
                  <TableCell className="hidden text-right tabular-nums @md:table-cell">{ruleThreshold(r)}</TableCell>
                  <TableCell className="hidden whitespace-nowrap @2xl:table-cell">{r.kind === "budget_ending" ? t("rules.currentBudget") : t("windowValue", { days: r.windowDays })}</TableCell>
                  <TableCell className="hidden @3xl:table-cell">{r.channels.map((c) => t(`channels.${c}`)).join(", ")}</TableCell>
                  <TableCell className="hidden @sm:table-cell">{r.active ? <Badge variant="success">{t("rules.on")}</Badge> : <Badge variant="neutral">{t("rules.off")}</Badge>}</TableCell>
                  <TableCell>
                    <span className="flex justify-end gap-1">
                      <Link href={`/alerts?edit=${r.id}#rule-form`} aria-label={t("rules.editLabel", { rule: ruleName(r) })} className={buttonVariants({ variant: "ghost", size: "sm" })}>
                        {t("rules.edit")}
                      </Link>
                      <DeleteRuleButton id={r.id} label={t("rules.deleteLabel", { rule: ruleName(r) })} />
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <RuleForm
          key={edited?.id ?? "new"}
          rule={edited}
          kinds={ALERT_KINDS}
          windows={ALERT_WINDOWS}
          channels={ALERT_CHANNELS}
          defaults={DEFAULT_THRESHOLDS}
          accounts={scopes.accounts}
          campaigns={scopes.campaigns.map((c) => ({ ...c, accountName: accountNames.get(c.accountId) ?? c.accountId }))}
        />
      </Section>

      <Section id="resolved" title={t("resolved.title")}>
        {overview.resolved.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("resolved.empty")}</p>
        ) : (
          <Table containerClassName={overview.resolved.length > 12 ? "max-h-[60dvh]" : undefined}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("open.rule")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("open.subject")}</TableHead>
                <TableHead className="text-right">{t("open.value")}</TableHead>
                <TableHead className="hidden text-right @xl:table-cell">{t("open.threshold")}</TableHead>
                <TableHead className="hidden @2xl:table-cell">{t("open.since")}</TableHead>
                <TableHead className="hidden @sm:table-cell">{t("resolved.resolvedAt")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.resolved.map((a) => {
                const f = figures(a);
                return (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      <div className="max-w-[min(16rem,100cqw_-_7rem)] min-w-16 *:block *:truncate">
                        <span>{t(`kinds.${a.kind}.name`)}</span>
                        <span className="text-xs font-normal @md:hidden">{subject(a)}</span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden @md:table-cell">{subject(a)}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.value}</TableCell>
                    <TableCell className="hidden text-right tabular-nums text-text-secondary @xl:table-cell">{f.threshold}</TableCell>
                    <TableCell className="hidden whitespace-nowrap @2xl:table-cell">{when(a.openedAt)}</TableCell>
                    <TableCell className="hidden whitespace-nowrap @sm:table-cell">{a.resolvedAt && when(a.resolvedAt)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>

      <Section id="history" title={t("history.title")}>
        {overview.history.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("history.empty")}</p>
        ) : (
          <Table containerClassName={overview.history.length > 12 ? "max-h-[50dvh]" : undefined}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("history.change")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("history.who")}</TableHead>
                <TableHead className="hidden @sm:table-cell">{t("history.when")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.history.map((e) => {
                const kind = e.detail?.split(" · ")[0];
                return (
                  <TableRow key={e.id}>
                    <TableCell>
                      <div className="max-w-[min(16rem,100cqw_-_1.5rem)] min-w-16 *:truncate @sm:max-w-[min(16rem,100cqw_-_12rem)]">
                        <div className="font-medium">{tt(`team.events.types.${e.type}`)}</div>
                        {kind && (ALERT_KINDS as readonly string[]).includes(kind) && <div className="text-xs text-muted-foreground">{t(`kinds.${kind as (typeof ALERT_KINDS)[number]}.name`)}</div>}
                      </div>
                    </TableCell>
                    <TableCell className="hidden @md:table-cell">{e.actor ?? "—"}</TableCell>
                    <TableCell className="hidden whitespace-nowrap @sm:table-cell">{when(e.createdAt)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>
    </div>
  );
}

function Section({ id, title, intro, bodyClassName, children }: { id: string; title: string; intro?: string; bodyClassName?: string; children: ReactNode }) {
  return (
    <Panel variant="plain" id={id} aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} description={intro} className="scroll-mt-6" bodyClassName={bodyClassName}>
      {children}
    </Panel>
  );
}
