import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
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
      <>
        <Link href="/manager?tab=builder" className="w-fit text-sm font-medium underline underline-offset-2">
          {t("draft.back")}
        </Link>
        <BuildView key={build.inputs.versionId} build={build} blocked={blocked} defaultName={`ADTsunami · ${t("draft.name")} · ${build.account.today}`} />
      </>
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
      <section aria-labelledby="builder-new" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="builder-new" className="text-base font-semibold">
            {t("new.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("new.intro")}</p>
        </div>
        <NewBuildForm accounts={builderAccounts} preselect={preselect} />
      </section>
      <section aria-labelledby="builder-drafts" className="glass-dense grid gap-3 rounded-lg p-5">
        <h2 id="builder-drafts" className="text-base font-semibold">
          {t("drafts.title")}
        </h2>
        {drafts.length === 0 ? (
          <EmptyState compact headingLevel={3} title={t("drafts.empty.title")} description={t("drafts.empty.body")} />
        ) : (
          <ul className="grid gap-2">
            {drafts.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                <Link href={`/manager?tab=builder&build=${d.id}`} className="font-medium break-words underline underline-offset-2">
                  {t("drafts.item", { account: names.get(d.adAccountId ?? "") ?? "—", count: d.concepts.length })}
                </Link>
                <span className="text-text-secondary">
                  {format.dateTime(d.updatedAt, { dateStyle: "medium", timeStyle: "short" })} · {d.publishIds.length ? t("drafts.published") : t("drafts.draft")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
