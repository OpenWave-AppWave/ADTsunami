/** The screen of one ad into an ad set (feature 035), or of one draft in it. */
export const oneAdLink = (adsetId: string, draft?: string) => `/campaigns/new-ad/${adsetId}${draft ? `?ad=${draft}` : ""}`;

/** Where a new ad starts: on one screen when its ad set is known, else in the five steps, with its campaign if there is one. */
export const newAdLink = ({ account, campaign, adset }: { account: string; campaign?: string | null; adset?: string | null }) =>
  adset ? oneAdLink(adset) : `/generator/new?${new URLSearchParams({ account, ...(campaign && { campaign }) })}`;
