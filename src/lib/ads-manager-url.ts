/** Ads Manager's page of a campaign, ad set or ad; without an id, of all the account has at that level. */
export function adsManagerUrl(adAccountId: string, type: "campaign" | "adset" | "ad", id: string | null) {
  const level = { campaign: ["campaigns", "selected_campaign_ids"], adset: ["adsets", "selected_adset_ids"], ad: ["ads", "selected_ad_ids"] }[type];
  return `https://adsmanager.facebook.com/adsmanager/manage/${level[0]}?act=${adAccountId}${id ? `&${level[1]}=${id}` : ""}`;
}
