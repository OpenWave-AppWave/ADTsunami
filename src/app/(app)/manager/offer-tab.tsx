import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { latestAudit, latestOffer } from "@/lib/manager/offer";
import { AUDIT_KEYS } from "@/lib/manager/offer-rules";
import type { ManagerAccount } from "@/lib/manager/view";
import { AuditButton, OfferForm } from "./offer-forms";

const tone = (score: number) => (score >= 8 ? "success" : score >= 5 ? "warning" : "danger");

/**
 * "Oferta" (B1): the offer of one scope (the team's default or an account, which starts from the default until it has
 * its own), the AI's value-equation scorecard of the saved offer, and "Użyj w generatorze".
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
      <section aria-label={t("scopeLabel")} className="glass-dense rounded-lg p-4">
        <LiveFilterForm aria-label={t("scopeLabel")} keep={["tab", "account"]} className="grid max-w-md gap-1.5">
          <Label htmlFor="offer-scope">{t("scope")}</Label>
          <NativeSelect id="offer-scope" name="scope" defaultValue={account?.id ?? "default"} className={cn(account && "border-brand-ink")}>
            <option value="default">{t("default")}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
        </LiveFilterForm>
      </section>

      <section aria-labelledby="offer-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="offer-title" className="text-base font-semibold break-words">
            {t("title", { name })}
          </h2>
          <p className="text-sm text-text-secondary">{t("intro")}</p>
          {own && <p className="text-xs text-muted-foreground">{t("savedAt", { date: format.dateTime(own.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>}
          {!own && fallback && <p className="text-sm text-warning">{t("inherited")}</p>}
        </div>
        <OfferForm key={account?.id ?? "default"} accountId={account?.id ?? null} initial={shown?.offer ?? null} />
      </section>

      <section aria-labelledby="offer-audit-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="grid gap-1">
          <h2 id="offer-audit-title" className="text-base font-semibold">
            {t("audit.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("audit.intro")}</p>
        </div>
        {own ? <AuditButton offerId={own.id} label={t("audit.run")} /> : <p className="text-sm text-text-secondary">{t("audit.needsSave")}</p>}
        {!audit ? (
          <EmptyState compact headingLevel={3} title={t("audit.empty.title")} description={t("audit.empty.body")} />
        ) : (
          <div className="grid gap-4">
            {stale && <p className="text-sm text-warning">{t("audit.stale")}</p>}
            <ul aria-label={t("audit.scorecard")} className="grid gap-3 @3xl/main:grid-cols-2">
              {AUDIT_KEYS.map((key) => {
                const row = audit.result.scores[key];
                return (
                  <li key={key} className="grid gap-1.5 rounded-md border border-border p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold">{t(`audit.keys.${key}`)}</h3>
                      <Badge variant={tone(row.score)} className="tabular-nums">
                        {t("audit.score", { score: row.score })}
                      </Badge>
                    </div>
                    <p className="text-sm break-words text-text-secondary">{row.improvement}</p>
                  </li>
                );
              })}
            </ul>
            <div className="grid gap-1">
              <h3 className="text-sm font-semibold">{t("audit.magic")}</h3>
              <p className="text-sm break-words">{audit.result.magicName}</p>
            </div>
            <div className="grid gap-1">
              <h3 className="text-sm font-semibold">{t("audit.callouts")}</h3>
              <ol className="grid list-decimal gap-1 pl-5 text-sm">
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
          </div>
        )}
        {own && (
          <Link href={`/generator/new?offer=${own.id}`} className={cn(buttonVariants({ variant: "secondary" }), "w-fit")}>
            {t("useInGenerator")}
          </Link>
        )}
      </section>
    </>
  );
}
