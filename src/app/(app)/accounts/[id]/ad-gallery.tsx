import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { cn } from "cn";
import { AdImage, AdStatusBadge } from "@/components/ad-parts";
import { AdScoreBadges } from "@/components/ad-score-badges";
import { EmptyState } from "@/components/empty-state";
import { FigureValue } from "@/components/figure";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Panel } from "@/components/panel";
import { buttonVariants } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { adGallery, GALLERY_PAGE_SIZE, galleryCampaigns, parseGalleryFilters } from "@/lib/ad-previews";
import { scoresFor } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";

type Params = Record<string, string | string[] | undefined>;

const pageButton = buttonVariants({ variant: "secondary", size: "sm" });
// A page that does not exist is drawn like a disabled button: present, plainly off.
const pageButtonOff = cn(pageButton, "pointer-events-none text-disabled shadow-[inset_0_0_0_1px_var(--border)]");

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
    <Panel
      variant="plain"
      aria-labelledby="ads-title"
      title={
        <span id="ads-title" className="scroll-mt-6">
          {t("title")}
        </span>
      }
      description={t("intro")}
      className="group/live"
      bodyClassName="grid gap-6"
    >
      <LiveFilterForm aria-label={t("filtersLabel")} className="grid items-end gap-3 @2xl/main:grid-cols-3 @5xl/main:flex @5xl/main:flex-wrap">
        <div className="grid min-w-0 gap-1.5 @5xl/main:w-72">
          <Label htmlFor="ads-q">{t("search")}</Label>
          <Input id="ads-q" type="search" name="q" defaultValue={filters.q ?? ""} maxLength={200} />
        </div>
        <div className="grid min-w-0 gap-1.5 @5xl/main:w-72">
          <Label htmlFor="ads-campaign">{t("campaign")}</Label>
          <Combobox
            id="ads-campaign"
            name="campaign"
            defaultValue={filters.campaign ?? ""}
            markActive
            options={[{ value: "", label: t("anyCampaign") }, ...campaigns.map((c) => ({ value: c.id ?? "", label: c.name }))]}
          />
        </div>
        <div className="grid min-w-0 gap-1.5 @5xl/main:w-48">
          <Label htmlFor="ads-status">{t("status")}</Label>
          <Select
            id="ads-status"
            name="status"
            defaultValue={filters.status ?? ""}
            markActive
            options={[
              { value: "", label: t("anyStatus") },
              { value: "active", label: t("statusActive") },
              { value: "paused", label: t("statusPaused") },
              { value: "other", label: t("statusOther") },
            ]}
          />
        </div>
      </LiveFilterForm>

      <div className="grid gap-6 transition-opacity group-has-[[data-pending]]/live:opacity-60">
        {ads.length === 0 ? (
          filtered ? (
            <EmptyState
              headingLevel={3}
              title={t("noMatch.title")}
              description={t("noMatch.body")}
              action={
                <Link href={`/accounts/${account.id}#ads-title`} className={buttonVariants({ variant: "secondary" })}>
                  {t("clear")}
                </Link>
              }
            />
          ) : (
            <EmptyState headingLevel={3} title={t("empty.title")} description={t("empty.body")} />
          )
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-x-6 gap-y-8">
            {ads.map((a) => (
              // The score badges explain themselves on focus, so they sit next to the link, not inside it. The whole
              // item takes the hover fill while the pointer is on the link.
              <li key={a.id} className="-m-2 grid content-start gap-3 p-2 has-[a:hover]:bg-accent">
                <Link href={`/ads/${a.id}`} className="group grid content-start gap-2">
                  <AdImage adId={a.id} image={a.image} alt="" className="aspect-square w-full outline -outline-offset-1 outline-border" />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="line-clamp-2 text-sm font-medium break-words underline-offset-4 group-hover:underline">{a.name}</span>
                    {a.campaignName && <span className="truncate text-xs text-muted-foreground">{a.campaignName}</span>}
                  </span>
                </Link>
                <span className="flex flex-wrap gap-1.5">
                  <AdStatusBadge status={a.status} />
                  <AdScoreBadges score={scores.get(a.id)} className="contents" />
                </span>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                  <Metric label={t("spend")} value={money(a.spend)} />
                  <Metric label={t("leads")} value={format.number(a.leads)} />
                  <Metric label={t("cpl")} value={a.cpl === null ? "—" : money(a.cpl)} />
                  <Metric label={t("qualified")} value={format.number(a.qualified)} />
                </dl>
              </li>
            ))}
          </ul>
        )}

        {/* `total`, not this page's ads: a page past the end (an old link) still offers the way back. */}
        {total > 0 && (
          <nav aria-label={t("pagination.label")} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm text-text-secondary">
            <span className="flex flex-wrap gap-x-4 tabular-nums">
              <span>{t("pagination.total", { count: total })}</span>
              {pages > 1 && <span>{t("pagination.status", { page, pages })}</span>}
            </span>
            {pages > 1 && (
              <div className="flex gap-2">
                {page > 1 ? (
                  <Link href={href(page - 1)} rel="prev" className={pageButton}>
                    {t("pagination.previous")}
                  </Link>
                ) : (
                  <span aria-disabled="true" className={pageButtonOff}>
                    {t("pagination.previous")}
                  </span>
                )}
                {page < pages ? (
                  <Link href={href(page + 1)} rel="next" className={pageButton}>
                    {t("pagination.next")}
                  </Link>
                ) : (
                  <span aria-disabled="true" className={pageButtonOff}>
                    {t("pagination.next")}
                  </span>
                )}
              </div>
            )}
          </nav>
        )}
      </div>
    </Panel>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="figure truncate">
        <FigureValue value={value} />
      </dd>
    </div>
  );
}
