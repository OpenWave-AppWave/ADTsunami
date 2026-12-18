import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { EmptyState } from "@/components/empty-state";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { adGallery, GALLERY_PAGE_SIZE, galleryCampaigns, parseGalleryFilters } from "@/lib/ad-previews";
import { scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";

type Params = Record<string, string | string[] | undefined>;

/** The account's ads as preview cards (feature 008): filters in the URL, 24 per page, each card opens the ad page. */
export async function AdGallery({ account, params }: { account: { id: string; timeZone: string; currency: string }; params: Params }) {
  const filters = parseGalleryFilters(params);
  const [{ ads, total }, campaigns, t, format] = await Promise.all([
    withoutQueryValues(adGallery(account, filters, filters.page)),
    galleryCampaigns(account.id),
    getTranslations("ads.gallery"),
    getFormatter(),
  ]);
  const scores = await scoresFor(ads.map((a) => a.id));
  const money = (value: number) => format.number(value, { style: "currency", currency: account.currency });
  const pages = Math.max(1, Math.ceil(total / GALLERY_PAGE_SIZE));
  const page = Math.min(filters.page, pages);
  const filtered = Boolean(filters.campaign || filters.status || filters.q);
  const query = new URLSearchParams();
  if (filters.campaign) query.set("campaign", filters.campaign);
  if (filters.status) query.set("status", filters.status);
  if (filters.q) query.set("q", filters.q);
  const href = (n: number) => {
    const next = new URLSearchParams(query);
    if (n > 1) next.set("page", String(n));
    return next.size ? `/accounts/${account.id}?${next}#ads-title` : `/accounts/${account.id}#ads-title`;
  };

  return (
    <section aria-labelledby="ads-title" className="glass-dense group/live grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h2 id="ads-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="text-sm text-text-secondary">{t("intro")}</p>
      </div>
      <LiveFilterForm aria-label={t("filtersLabel")} className="grid items-end gap-3 @2xl/main:grid-cols-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="ads-q">{t("search")}</Label>
          <Input id="ads-q" type="search" name="q" defaultValue={filters.q ?? ""} maxLength={200} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="ads-campaign">{t("campaign")}</Label>
          <NativeSelect id="ads-campaign" name="campaign" defaultValue={filters.campaign ?? ""} className={cn(filters.campaign && "border-brand-ink")}>
            <option value="">{t("anyCampaign")}</option>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id ?? ""}>
                {c.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="ads-status">{t("status")}</Label>
          <NativeSelect id="ads-status" name="status" defaultValue={filters.status ?? ""} className={cn(filters.status && "border-brand-ink")}>
            <option value="">{t("anyStatus")}</option>
            <option value="active">{t("statusActive")}</option>
            <option value="paused">{t("statusPaused")}</option>
            <option value="other">{t("statusOther")}</option>
          </NativeSelect>
        </div>
      </LiveFilterForm>

      {ads.length === 0 ? (
        filtered ? (
          <EmptyState compact headingLevel={3} title={t("noMatch.title")} description={t("noMatch.body")} action={<Link href={`/accounts/${account.id}#ads-title`} className={buttonVariants({ variant: "outline", size: "sm" })}>{t("clear")}</Link>} />
        ) : (
          <EmptyState compact headingLevel={3} title={t("empty.title")} description={t("empty.body")} />
        )
      ) : (
        <ul className="grid gap-4 transition-opacity group-has-[[data-pending]]/live:opacity-60 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))]">
          {ads.map((a) => (
            // The score badges explain themselves on focus, so they sit next to the link, not inside it.
            <li key={a.id} className="grid h-full grid-rows-[auto_1fr] overflow-hidden rounded-lg border border-border bg-dense-solid transition-colors duration-120 has-[a:hover]:border-ring/60">
              <Link href={`/ads/${a.id}`} className="group grid content-start">
                <AdImage adId={a.id} image={a.image} alt="" className="aspect-square w-full" />
                <span className="grid gap-0.5 px-3 pt-3">
                  <span className="truncate text-sm font-semibold group-hover:underline">{a.name}</span>
                  {a.campaignName && <span className="truncate text-xs text-muted-foreground">{a.campaignName}</span>}
                </span>
              </Link>
              <div className="grid content-between gap-2 p-3 pt-2">
                <span className="flex flex-wrap gap-1.5">
                  <AdStatusBadge status={a.status} />
                  <AdScoreBadges score={scores.get(a.id)} className="contents" />
                </span>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                  <div className="grid">
                    <dt className="text-muted-foreground">{t("spend")}</dt>
                    <dd className="font-medium tabular-nums">{money(a.spend)}</dd>
                  </div>
                  <div className="grid">
                    <dt className="text-muted-foreground">{t("leads")}</dt>
                    <dd className="font-medium tabular-nums">{format.number(a.leads)}</dd>
                  </div>
                  <div className="grid">
                    <dt className="text-muted-foreground">{t("cpl")}</dt>
                    <dd className="font-medium tabular-nums">{a.cpl === null ? "—" : money(a.cpl)}</dd>
                  </div>
                  <div className="grid">
                    <dt className="text-muted-foreground">{t("qualified")}</dt>
                    <dd className="font-medium tabular-nums">{format.number(a.qualified)}</dd>
                  </div>
                </dl>
              </div>
            </li>
          ))}
        </ul>
      )}

      <nav aria-label={t("pagination.label")} className="flex flex-wrap items-center justify-between gap-3 text-sm text-text-secondary">
        <span>
          {t("pagination.total", { count: total })}
          {pages > 1 && ` · ${t("pagination.status", { page, pages })}`}
        </span>
        {pages > 1 && (
          <div className="flex gap-2">
            {page > 1 ? (
              <Link href={href(page - 1)} rel="prev" className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("pagination.previous")}
              </Link>
            ) : (
              <span aria-disabled="true" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-events-none opacity-50")}>
                {t("pagination.previous")}
              </span>
            )}
            {page < pages ? (
              <Link href={href(page + 1)} rel="next" className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("pagination.next")}
              </Link>
            ) : (
              <span aria-disabled="true" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "pointer-events-none opacity-50")}>
                {t("pagination.next")}
              </span>
            )}
          </div>
        )}
      </nav>
    </section>
  );
}
