/** Where a new ad starts, with the campaign and the ad set it should go into when they are known. */
export const newAdLink = (to: { account: string; campaign?: string | null; adset?: string | null }) =>
  `/generator/new?${new URLSearchParams(Object.entries(to).filter((entry): entry is [string, string] => Boolean(entry[1])))}`;
