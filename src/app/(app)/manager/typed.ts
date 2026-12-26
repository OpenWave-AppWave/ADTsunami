/** A typed amount ("1 500,50") as a number; empty is null, anything else NaN (refused by the server). */
export const amount = (v: string) => (v.trim() === "" ? null : Number(v.replace(/[\s\u00a0]/g, "").replace(",", ".")));

/** A stored number as a member would type it, without parting thousands ("0,8" in Polish); empty for none. */
export const typedNumber = (v: string | number | null | undefined, locale: string) => {
  if (v === null || v === undefined) return "";
  const plain = String(Number(v));
  return locale === "pl" ? plain.replace(".", ",") : plain;
};
