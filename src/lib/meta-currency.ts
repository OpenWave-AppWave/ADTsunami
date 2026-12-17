// Meta's currency offsets (developers.facebook.com/documentation/ads-commerce/marketing-api/currencies): amounts such
// as amount_spent are in 1/100 of the currency, except these, which count whole units. Intl's digits differ (e.g. TWD, BHD).
const WHOLE_UNITS = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
const HUNDRED = BigInt(100);

/** A Meta offset amount (e.g. amount_spent "123456", never negative) as a decimal string in major units. */
export function metaAmountToMajor(amount: bigint, currency: string): string {
  if (WHOLE_UNITS.has(currency)) return amount.toString();
  return `${amount / HUNDRED}.${(amount % HUNDRED).toString().padStart(2, "0")}`;
}

/**
 * An amount a member typed (major units, "150", "150.5" or "1 500,50") as Meta's offset units of `currency`, or null
 * when it is not a positive amount with at most the currency's decimals (none for whole-unit currencies).
 */
export function majorToMetaAmount(value: string, currency: string): bigint | null {
  const typed = value.replace(/[\s\u00a0]/g, "").replace(",", ".");
  const match = (WHOLE_UNITS.has(currency) ? /^(\d{1,15})$/ : /^(\d{1,15})(?:\.(\d{1,2}))?$/).exec(typed);
  if (!match) return null;
  const amount = WHOLE_UNITS.has(currency) ? BigInt(match[1]) : BigInt(match[1]) * HUNDRED + BigInt((match[2] ?? "0").padEnd(2, "0"));
  return amount > BigInt(0) ? amount : null;
}
