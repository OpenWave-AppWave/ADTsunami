/** As it is stored: two decimals. */
const cents = (v: number) => Math.round(v * 100) / 100;

/** The most a lead may cost: what a customer is worth (or leaves as gross profit) × the share for marketing × the share of leads that become customers, both in %. */
export const maxCpl = (customerValue: number, marketingPct: number, closeRate: number) => Math.round((cents(customerValue) * cents(marketingPct) * cents(closeRate)) / 100) / 100;
