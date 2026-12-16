// Meta's currency offsets (developers.facebook.com/documentation/ads-commerce/marketing-api/currencies): amounts such
// as amount_spent are in 1/100 of the currency, except these, which count whole units. Intl's digits differ (e.g. TWD, BHD).
const WHOLE_UNITS = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
const HUNDRED = BigInt(100);

/** A Meta offset amount (e.g. amount_spent "123456", never negative) as a decimal string in major units. */
export function metaAmountToMajor(amount: bigint, currency: string): string {
  if (WHOLE_UNITS.has(currency)) return amount.toString();
  return `${amount / HUNDRED}.${(amount % HUNDRED).toString().padStart(2, "0")}`;
}
