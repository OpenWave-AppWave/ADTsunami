import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { EmptyState } from "@/components/empty-state";
import { Gauge } from "@/components/gauge";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { latestAudit, latestOffer } from "@/lib/manager/offer";
import { AUDIT_KEYS } from "@/lib/manager/offer-rules";
import type { ManagerAccount } from "@/lib/manager/view";
import { AuditButton, OfferForm } from "./offer-forms";

const subhead = "text-xs text-muted-foreground";

/**
 * "Oferta" (B1): the offer of one scope (the team's default or an account, which starts from the default until it has
 * its own), the AI's value-equation scorecard of the saved offer, and a new ad made from it.
 */
export async function OfferTab({ accounts, scope }: { accounts: ManagerAccount[]; scope: string | null }) {
  const [t, format] = await Promise.all([getTranslations("manager.offer"), getFormatter()]);
  const account = accounts.find((a) => a.id === scope) ?? null;
  const [own, fallback, audit] = await Promise.all([latestOffer(account?.id ?? null), account ? latestOffer(null) : null, latestAudit(account?.id ?? null)]);
  const shown = own ?? fallback;
  const name = account?.name ?? t("default");
  const stale = audit && own && audit.offerId !== own.id;
  return (
    <>
      <LiveFilterForm aria-label={t("scopeLabel")} keep={["tab", "account"]} className="grid w-full max-w-xs min-w-0 gap-1.5 sm:w-72">
        <Label htmlFor="offer-scope">{t("scope")}</Label>
        <Select
          id="offer-scope"
          name="scope"
          defaultValue={account?.id ?? "default"}
          allValue={account?.id ?? "default"}
          options={[{ value: "default", label: t("default") }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]}
          className={cn(account && "font-medium shadow-[inset_0_0_0_1px_var(--foreground)]")}
        />
      </LiveFilterForm>

      <Panel
        variant="plain"
        aria-labelledby="offer-title"
        title={
          <span id="offer-title" className="break-words">
            {t("title", { name })}
          </span>
        }
        description={t("intro")}
        action={
          own && (
            <Link href={`/generator/new?offer=${own.id}`} className={buttonVariants({ variant: "secondary" })}>
              {t("makeAd")}
            </Link>
          )
        }
        bodyClassName="grid gap-5"
      >
        {own && <p className="text-xs text-muted-foreground">{t("savedAt", { date: format.dateTime(own.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
        {!own && fallback && <p className="text-sm text-warning">{t("inherited")}</p>}
        <OfferForm key={account?.id ?? "default"} accountId={account?.id ?? null} initial={shown?.offer ?? null} />
      </Panel>

      <Panel
        variant="plain"
        aria-labelledby="offer-audit-title"
        title={<span id="offer-audit-title">{t("audit.title")}</span>}
        description={t("audit.intro")}
        bodyClassName="grid gap-8"
      >
        {own ? <AuditButton offerId={own.id} label={t("audit.run")} /> : <p className="text-sm text-text-secondary">{t("audit.needsSave")}</p>}
        {!audit ? (
          <EmptyState compact headingLevel={3} className="px-0" title={t("audit.empty.title")} description={t("audit.empty.body")} />
        ) : (
          <>
            {stale && <p className="text-sm text-warning">{t("audit.stale")}</p>}
            <ul aria-label={t("audit.scorecard")} className="grid gap-x-10 gap-y-6 @3xl/main:grid-cols-2">
              {AUDIT_KEYS.map((key) => {
                const row = audit.result.scores[key];
                return (
                  <li key={key} className="grid content-start gap-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <h3 className="text-sm font-medium">{t(`audit.keys.${key}`)}</h3>
                      {/* Out of ten, so the gauge has a real base; a weak score (under 5) is the news. */}
                      <span className={cn("figure text-sm whitespace-nowrap", row.score < 5 && "text-destructive")}>{t("audit.score", { score: row.score })}</span>
                    </div>
                    <Gauge value={row.score} of={10} />
                    <p className="pt-1 text-sm break-words text-text-secondary">{row.improvement}</p>
                  </li>
                );
              })}
            </ul>
            <div className="grid gap-1">
              <h3 className={subhead}>{t("audit.magic")}</h3>
              <p className="text-sm break-words">{audit.result.magicName}</p>
            </div>
            <div className="grid gap-1">
              <h3 className={subhead}>{t("audit.callouts")}</h3>
              <ol className="grid max-w-prose list-decimal gap-1 pl-5 text-sm">
                {audit.result.callouts.map((c, i) => (
                  <li key={i} className="break-words">
                    {c}
                  </li>
                ))}
              </ol>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("audit.meta", { model: audit.model, cost: format.number(audit.cost, { style: "currency", currency: "USD", maximumFractionDigits: 4 }), date: format.dateTime(audit.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}
            </p>
          </>
        )}
      </Panel>
    </>
  );
}
