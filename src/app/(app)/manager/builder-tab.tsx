import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Panel } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { runwareStatus } from "@/lib/ad-generator/service";
import { builderGoal, getBuild, listBuilds } from "@/lib/manager/builder";
import { latestOffers } from "@/lib/manager/offer";
import type { ManagerAccount } from "@/lib/manager/view";
import { type BuilderAccount, BuildView, NewBuildForm } from "./builder-forms";

/**
 * "Kreator" (B2): a new campaign from an offer and the account's goal, or one draft (`?build=<id>`) to edit, give
 * images and publish through 015; earlier drafts are listed so a member can come back to them.
 */
export async function BuilderTab({ accounts, buildId, preselect }: { accounts: ManagerAccount[]; buildId: string; preselect: string | null }) {
  const [t, format] = await Promise.all([getTranslations("manager.builder"), getFormatter()]);
  const ids = accounts.map((a) => a.id);
  const build = buildId ? await getBuild(buildId) : null;

  if (build && ids.includes(build.account.id)) {
    const [runware, tg] = await Promise.all([runwareStatus(), getTranslations("generator")]);
    let blocked: string | null = null;
    if (!runware) blocked = tg("notConfigured");
    else if (runware.monthSpentUsd >= runware.budgetUsd) {
      const resets = new Date(runware.monthStartsAt);
      resets.setMonth(resets.getMonth() + 1);
      blocked = tg("budgetReached", { date: format.dateTime(resets, { dateStyle: "medium" }) });
    }
    return (
      // The back link belongs to the draft under it, so it sits closer to it than the tab's 40 px section gap.
      <div className="grid gap-5">
        <Link href="/manager?tab=builder" className="w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
          {t("draft.back")}
        </Link>
        <BuildView key={build.inputs.versionId} build={build} blocked={blocked} defaultName={`ADTsunami · ${t("draft.name")} · ${build.account.today}`} />
      </div>
    );
  }

  const [offers, drafts] = await Promise.all([latestOffers(ids), listBuilds(ids)]);
  const fallback = offers.find((o) => o.adAccountId === null);
  const label = (o: (typeof offers)[number]) => `${o.adAccountId ? t("new.ownOffer") : t("new.defaultOffer")}: ${(o.offer.offerName || o.offer.offer).slice(0, 80)}`;
  const builderAccounts: BuilderAccount[] = await Promise.all(
    accounts.map(async (a) => {
      const own = offers.find((o) => o.adAccountId === a.id);
      return { id: a.id, name: a.name, currency: a.currency, goal: await builderGoal(a.id), offers: [own, fallback].filter((o) => o !== undefined).map((o) => ({ id: o.id, label: label(o) })) };
    }),
  );
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return (
    <>
      <Panel variant="plain" aria-labelledby="builder-new" title={<span id="builder-new">{t("new.title")}</span>} description={t("new.intro")}>
        <NewBuildForm accounts={builderAccounts} preselect={preselect} />
      </Panel>
      <Panel variant="plain" aria-labelledby="builder-drafts" title={<span id="builder-drafts">{t("drafts.title")}</span>}>
        {drafts.length === 0 ? (
          <EmptyState compact headingLevel={3} className="px-0" title={t("drafts.empty.title")} description={t("drafts.empty.body")} />
        ) : (
          <ul className="grid gap-3">
            {drafts.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
                <span className="grid min-w-0 gap-0.5">
                  <Link href={`/manager?tab=builder&build=${d.id}`} className="font-medium break-words underline-offset-4 hover:underline">
                    {t("drafts.item", { account: names.get(d.adAccountId ?? "") ?? "—", count: d.concepts.length })}
                  </Link>
                  <time dateTime={d.updatedAt.toISOString()} className="text-xs text-muted-foreground tabular-nums">
                    {format.dateTime(d.updatedAt, { dateStyle: "medium", timeStyle: "short" })}
                  </time>
                </span>
                <Badge variant={d.publishIds.length ? "success" : "neutral"}>{d.publishIds.length ? t("drafts.published") : t("drafts.draft")}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
