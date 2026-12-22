import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { listProposals, type ProposalView } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { APP_NAMES } from "@/lib/ocean-apps";
import { listErasures } from "@/lib/connect/erasure";
import { Decision } from "./decision";
import { ErasureDecision } from "./erasure";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("approvals"))("title") };
}

/** What AI assistants proposed: the exact change to a lead, with the values behind the tokens, for a member to decide. */
export default async function ApprovalsPage() {
  await requireMember();
  const [{ items, total }, erasures, t, stages, contacts, format] = await Promise.all([
    withoutQueryValues(listProposals()),
    withoutQueryValues(listErasures()),
    getTranslations("approvals"),
    getTranslations("leads.stages"),
    getTranslations("leads.detail.contact.kinds"),
    getFormatter(),
  ]);
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });

  const amount = (l: { value: string | null; currency: string | null }) =>
    l.value !== null && l.currency ? format.number(Number(l.value), { style: "currency", currency: l.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }) : t("none");

  /** Everything the change does, as label and value; long texts keep their lines. */
  function facts({ proposed, before, after }: NonNullable<ProposalView["change"]>): [string, string][] {
    const rows: [string, string][] = [];
    const note = proposed.kind === "note" ? proposed.params.text : proposed.kind === "contact" ? proposed.params.note : undefined;
    if (proposed.kind === "contact") rows.push([t("facts.contact"), contacts(proposed.params.kind)]);
    if (note) rows.push([t("facts.note"), note]);
    const compare = (label: string, show: (l: typeof before) => string) => {
      if (show(before) !== show(after)) rows.push([label, t("change", { before: show(before), after: show(after) })]);
    };
    compare(t("facts.stage"), (l) => stages(l.stage));
    compare(t("facts.value"), amount);
    compare(t("facts.meeting"), (l) => (l.meetingAt ? when(l.meetingAt) : t("none")));
    compare(t("facts.next"), (l) => (l.followUpAt ? when(l.followUpAt) : t("none")));
    return rows.length ? rows : [[t(`kinds.${proposed.kind}`), t("nothing")]];
  }

  const header = <PageHeader title={t("title")} description={t("description")} />;
  if (!items.length && !erasures.length) {
    return (
      <div className="grid gap-10">
        {header}
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Link href="/integrations#api" className={buttonVariants()}>
              {t("empty.action")}
            </Link>
          }
        />
      </div>
    );
  }
  return (
    <div className="grid gap-10">
      {header}
      <ul className="grid max-w-3xl gap-4">
        {erasures.map((e) => {
          const name = e.leadName ?? t("noName");
          const app = APP_NAMES[e.app];
          return (
            <li key={e.id} id={e.id} className="scroll-mt-20">
              <Panel title={t("erasure.title", { app })} description={when(e.receivedAt)} bodyClassName="grid gap-4">
                <p className="text-sm">
                  <Link href={`/leads/${e.leadId}`} className="font-medium break-words underline decoration-1 underline-offset-2">
                    {t("lead", { name })}
                  </Link>
                </p>
                <p className="text-sm text-text-secondary">{t("erasure.body", { app })}</p>
                <ErasureDecision id={e.id} name={name} />
              </Panel>
            </li>
          );
        })}
        {items.map((p) => {
          const what = t(`kinds.${p.kind}`);
          const name = p.leadName ?? t("noName");
          return (
            <li key={p.id} id={p.id} className="scroll-mt-20">
              <Panel title={what} description={`${t("from", { name: p.sourceName, date: when(p.createdAt) })} · ${t("until", { date: format.dateTime(p.expiresAt, { dateStyle: "medium" }) })}`} bodyClassName="grid gap-4">
                <p className="text-sm">
                  <Link href={`/leads/${p.leadId}`} className="font-medium break-words underline decoration-1 underline-offset-2">
                    {t("lead", { name })}
                  </Link>
                </p>
                {!p.change ? (
                  <p className="text-sm text-text-secondary">{t(`blocked.${p.blocked ?? "invalid"}`)}</p>
                ) : (
                  <dl className="grid gap-3 text-sm">
                    {facts(p.change).map(([label, value]) => (
                      <div key={label} className="grid gap-0.5">
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                        <dd className="break-words whitespace-pre-wrap">{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                <Decision id={p.id} what={what} lead={name} version={p.change?.before.version ?? null} />
              </Panel>
            </li>
          );
        })}
      </ul>
      {total > items.length && <p className="text-sm text-text-secondary">{t("more", { shown: items.length, total })}</p>}
    </div>
  );
}
