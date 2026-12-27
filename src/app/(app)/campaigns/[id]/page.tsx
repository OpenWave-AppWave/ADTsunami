import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { type ReactNode, Suspense } from "react";
import { AdStatusBadge } from "@/components/ad-parts";
import { PageHeader } from "@/components/page-header";
import { Panel } from "@/components/panel";
import { TideProgress } from "@/components/tide-progress";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CampaignStatus } from "@/db/schema";
import type { LiveObject } from "@/lib/ad-object";
import { heldBudget, money } from "@/lib/ad-change-text";
import { campaignForPage, changeHistory, liveCampaign } from "@/lib/ad-changes";
import { adStatus } from "@/lib/ad-preview";
import { campaignStatus } from "@/lib/ad-status";
import { campaignGoalOf } from "@/lib/campaign-goal";
import { withoutQueryValues } from "@/lib/db";
import { newAdLink } from "@/lib/new-ad-link";
import { requireMember } from "@/lib/session";
import { CampaignStatusBadge } from "../../accounts/badges";
import { RecentChanges } from "../../changes/change-parts";
import { ChangeControls, ChangeNotice } from "../change-controls";
import { LiveControls, UnlessRemoved } from "../live-controls";
import { MaxCplButton } from "../max-cpl-dialog";
import { ObjectMenu } from "../object-menu";
import { actionLabelsFrom, stickyActionCell, stickyActionHead } from "../sticky-actions";
import { CampaignChat } from "./chat-panel";

type Props = { params: Promise<{ id: string }> };

const backLink = "w-fit text-sm text-text-secondary underline-offset-4 hover:text-foreground hover:underline";

async function load(params: Props["params"]) {
  const { id } = await params;
  return withoutQueryValues(campaignForPage(id));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  await requireMember();
  const found = await load(params);
  return { title: found?.name ?? (await getTranslations("campaignPage"))("fallbackTitle") };
}

/** The budget an object holds now (offset units), for the controls; null when it holds none. */
const liveBudget = (o: LiveObject) =>
  o.dailyBudget !== null ? { field: "daily_budget" as const, units: o.dailyBudget.toString() } : o.lifetimeBudget !== null ? { field: "lifetime_budget" as const, units: o.lifetimeBudget.toString() } : null;
const liveSwitch = (o: LiveObject) => (o.status === "other" ? null : o.status);

/**
 * One campaign (feature 014): its status and budget and its ad sets read live from Meta when the page opens, its ads,
 * the controls to pause, resume and change budgets, and its latest changes. What is stored shows at once and gives way
 * to the live state when Meta answers.
 */
export default async function CampaignPage({ params }: Props) {
  const { user } = await requireMember();
  const found = await load(params);
  if (!found) notFound();
  const reading = found.access === "unavailable" ? null : withoutQueryValues(liveCampaign(user.id, found.id));
  // Whoever waits for it hears of a failure too; this only keeps one from ending the process before anybody does.
  reading?.catch(() => {});
  const [history, goal, t, tc, format] = await Promise.all([
    withoutQueryValues(changeHistory({ campaignId: found.id }, 10)),
    withoutQueryValues(campaignGoalOf(found.id)),
    getTranslations("campaignPage"),
    getTranslations("campaigns.actions"),
    getFormatter(),
  ]);
  const tm = await getTranslations("campaigns.maxCpl");
  const percent = (v: number) => format.number(v / 100, { style: "percent", maximumFractionDigits: 2 });
  const { name } = found;
  const stored = { status: found.status, budget: heldBudget(found.dailyBudget, found.lifetimeBudget, found.currency) };
  const controls = found.access === "ok";
  const removed = found.status === "archived" || found.status === "deleted";
  const gone = reading?.then(
    (live) => live?.status === "other",
    () => false,
  );
  const parts = { found, removed };

  return (
    <div className="grid gap-10">
      <div className="grid gap-3">
        <Link href={`/accounts/${found.adAccountId}`} className={backLink}>
          {t("back", { name: found.accountName })}
        </Link>
        <PageHeader
          title={
            <Suspense fallback={name}>
              <LiveName reading={reading} name={name} />
            </Suspense>
          }
          description={t.rich("description", { id: found.id, code: (chunks) => <span className="font-mono">{chunks}</span> })}
          actions={
            <>
              <CampaignChat campaignId={found.id} name={name} />
              <Link href={`/compare?kind=campaign&a=${found.id}`} className={buttonVariants({ variant: "secondary" })}>
                {t("compareWith")}
              </Link>
              {controls && !removed && (
                <UnlessRemoved removed={gone}>
                  <Link href={`/campaigns/edit/campaign/${found.id}?${new URLSearchParams({ from: `/campaigns/${found.id}` })}`} className={buttonVariants({ variant: "secondary" })}>
                    {t("edit")}
                  </Link>
                </UnlessRemoved>
              )}
              {controls && (
                <LiveControls
                  live={reading?.then((live) => live && { name: live.name ?? name, status: liveSwitch(live), budget: live.status === "other" ? null : liveBudget(live) })}
                  type="campaign"
                  id={found.id}
                  name={name}
                  currency={found.currency}
                  // With issues it is switched on all the same, as in the list of campaigns.
                  status={found.status === "with_issues" ? "active" : found.status === "active" || found.status === "paused" ? found.status : null}
                  budget={removed ? null : stored.budget}
                  size="default"
                />
              )}
              {controls && !removed && (
                <UnlessRemoved removed={gone}>
                  <ObjectMenu ownPage editable type="campaign" id={found.id} name={name} accountId={found.adAccountId} currency={found.currency} />
                  <Link href={newAdLink({ account: found.adAccountId, campaign: found.id })} className={buttonVariants()}>
                    {tc("addAdset")}
                  </Link>
                </UnlessRemoved>
              )}
            </>
          }
        />
      </div>

      <Section
        id="campaign-status"
        title={t("statusTitle")}
        description={
          <Suspense fallback={t("reading")}>
            <Freshness reading={reading} />
          </Suspense>
        }
      >
        <div className="grid gap-4">
          <dl className="flex flex-wrap gap-x-12 gap-y-4 text-sm">
            <Suspense fallback={<State {...stored} currency={found.currency} />}>
              <LiveState reading={reading} stored={stored} currency={found.currency} />
            </Suspense>
            <Item label={tm("menu")}>
              <span className="tabular-nums">
                <MaxCplButton id={found.id} name={name} currency={found.currency} value={goal?.maxCpl ?? null} />
              </span>
              {goal && (
                <span className="block text-xs text-muted-foreground tabular-nums">
                  {tm("formula", { value: format.number(goal.customerValue, { style: "currency", currency: found.currency }), share: percent(goal.marketingPct), rate: percent(goal.closeRate) })}
                </span>
              )}
            </Item>
          </dl>
          {found.access !== "ok" && <ChangeNotice access={found.access} />}
        </div>
      </Section>

      <Section id="campaign-adsets" title={t("adsetsTitle")}>
        <Suspense fallback={<Adsets {...parts} live={undefined} />}>
          <LiveAdsets reading={reading} {...parts} />
        </Suspense>
      </Section>

      <Section id="campaign-ads" title={t("adsTitle")}>
        {found.ads.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("noAds")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("columns.name")}</TableHead>
                <TableHead className="hidden @md:table-cell">{t("columns.status")}</TableHead>
                {controls && (
                  <TableHead className={stickyActionHead}>
                    <span className="sr-only">{t("columns.actions")}</span>
                  </TableHead>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {found.ads.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    <Link
                      href={`/ads/${a.id}`}
                      className="block max-w-[min(16rem,100cqw_-_8.5rem)] truncate font-medium underline-offset-4 hover:underline @md:max-w-[min(16rem,100cqw_-_16.5rem)] @xl:max-w-[min(16rem,100cqw_-_22.5rem)]"
                    >
                      {a.name ?? a.id}
                    </Link>
                  </TableCell>
                  <TableCell className="hidden @md:table-cell">
                    <AdStatusBadge status={a.status} />
                  </TableCell>
                  {controls && (
                    <TableCell className={stickyActionCell}>
                      <div className={`flex justify-end gap-1.5 *:flex-nowrap ${actionLabelsFrom.xl}`}>
                        <ChangeControls type="ad" id={a.id} name={a.name ?? a.id} currency={found.currency} status={a.status === "active" || a.status === "paused" ? a.status : null} budget={null} />
                        <ObjectMenu
                          type="ad"
                          id={a.id}
                          name={a.name ?? a.id}
                          accountId={found.adAccountId}
                          currency={found.currency}
                          editable={a.status !== "other"}
                          switchOn={found.status === "paused" || a.adsetStatus === "paused"}
                          details={`/ads/${a.id}`}
                          edit={`/campaigns/edit/ad/${a.id}?${new URLSearchParams({ from: `/campaigns/${found.id}` })}`}
                        />
                      </div>
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      <RecentChanges rows={history} id="campaign-changes" />
    </div>
  );
}

type Found = NonNullable<Awaited<ReturnType<typeof campaignForPage>>>;
type Reading = ReturnType<typeof liveCampaign> | null;
type Stored = { status: CampaignStatus | null; budget: { field: string; units: string } | null };

async function LiveName({ reading, name }: { reading: Reading; name: string }) {
  return (await reading)?.name ?? name;
}

async function Freshness({ reading }: { reading: Reading }) {
  return (await getTranslations("campaignPage"))((await reading) ? "live" : "cached");
}

async function State({ status, budget, currency }: Stored & { currency: string }) {
  const [t, shown] = await Promise.all([getTranslations("campaignPage"), budgetWords(currency)]);
  return (
    <>
      <Item label={t("status")}>
        <CampaignStatusBadge status={status} />
      </Item>
      <Item label={t("budget")}>
        <span className="tabular-nums">{shown(budget)}</span>
      </Item>
    </>
  );
}

async function LiveState({ reading, stored, currency }: { reading: Reading; stored: Stored; currency: string }) {
  const live = await reading;
  return <State {...(live ? { status: campaignStatus(live.delivery), budget: liveBudget(live) } : stored)} currency={currency} />;
}

/** A budget in words; without one it is set on the ad sets. */
async function budgetWords(currency: string) {
  const [t, format] = await Promise.all([getTranslations("campaignPage"), getFormatter()]);
  return (b: Stored["budget"]) => (b ? t(b.field === "daily_budget" ? "daily" : "lifetime", { amount: money(format, b.units, currency) }) : t("onAdsets"));
}

async function LiveAdsets({ reading, removed, ...props }: { reading: Reading; found: Found; removed: boolean }) {
  const live = await reading;
  return <Adsets {...props} live={live} removed={removed || live?.status === "other"} />;
}

/** The ad sets as Meta has them now; `live` undefined: still being read, null: could not be read. Then only their names are known. */
async function Adsets({ found, live, removed }: { found: Found; live: LiveObject | null | undefined; removed: boolean }) {
  const [t, shownBudget] = await Promise.all([getTranslations("campaignPage"), budgetWords(found.currency)]);
  const controls = found.access === "ok";
  return (
    <div className="grid gap-3">
      {live === undefined ? <TideProgress label={t("reading")} /> : live === null && <p className="max-w-prose text-sm text-warning">{t("adsetsLive")}</p>}
      {(live ? live.adsets.length : found.adsets.length) === 0 ? (
        <p className="text-sm text-text-secondary">{t("noAdsets")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.name")}</TableHead>
              <TableHead className="hidden @md:table-cell">{t("columns.status")}</TableHead>
              <TableHead className="hidden @lg:table-cell">{t("columns.budget")}</TableHead>
              {controls && live && (
                <TableHead className={stickyActionHead}>
                  <span className="sr-only">{t("columns.actions")}</span>
                </TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {live
              ? live.adsets.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      <span className="block max-w-[min(16rem,100cqw_-_10.5rem)] truncate @md:max-w-[min(16rem,100cqw_-_18.5rem)] @lg:max-w-[min(16rem,100cqw_-_28.5rem)] @3xl:max-w-[min(16rem,100cqw_-_39.5rem)]">{a.name ?? a.id}</span>
                    </TableCell>
                    <TableCell className="hidden @md:table-cell">
                      <AdStatusBadge status={adStatus(a.delivery)} />
                    </TableCell>
                    <TableCell className="hidden tabular-nums @lg:table-cell">{liveBudget(a) ? shownBudget(liveBudget(a)) : <span className="text-muted-foreground">—</span>}</TableCell>
                    {controls && (
                      <TableCell className={stickyActionCell}>
                        <div className={`flex justify-end gap-1.5 *:flex-nowrap ${actionLabelsFrom["3xl"]}`}>
                          <ChangeControls type="adset" id={a.id} name={a.name ?? a.id} currency={found.currency} status={liveSwitch(a)} budget={liveBudget(a)} />
                          <ObjectMenu
                            type="adset"
                            id={a.id}
                            name={a.name ?? a.id}
                            accountId={found.adAccountId}
                            currency={found.currency}
                            editable={!removed && liveSwitch(a) !== null}
                            add={newAdLink({ account: found.adAccountId, campaign: found.id, adset: a.id })}
                            edit={`/campaigns/edit/adset/${a.id}?${new URLSearchParams({ from: `/campaigns/${found.id}` })}`}
                          />
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              : found.adsets.map((a) => (
                  <TableRow key={a.id}>
                    <TableCell className="font-medium">
                      <span className="block max-w-[min(16rem,100cqw_-_8rem)] truncate @md:max-w-[min(16rem,100cqw_-_16rem)] @lg:max-w-[min(16rem,100cqw_-_26rem)] @3xl:max-w-[min(16rem,100cqw_-_37rem)]">{a.name}</span>
                    </TableCell>
                    <TableCell className="hidden text-muted-foreground @md:table-cell">—</TableCell>
                    <TableCell className="hidden text-muted-foreground @lg:table-cell">—</TableCell>
                  </TableRow>
                ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Panel variant="plain" aria-labelledby={`${id}-title`} title={<span id={`${id}-title`}>{title}</span>} description={description}>
      {children}
    </Panel>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid content-start gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
