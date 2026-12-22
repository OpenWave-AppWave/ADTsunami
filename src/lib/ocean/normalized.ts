/**
 * `text.normalize(form)` for text from outside. A letter keeps at most 30 marks, as in Unicode's stream-safe format: what
 * people write has far fewer. The two halfwidth sound marks count too, as the compatible forms make marks of them.
 */
export const normalized = (text: string, form: "NFC" | "NFD" | "NFKC" | "NFKD" = "NFC"): string => text.replace(/([\p{M}\uff9e\uff9f]{30})[\p{M}\uff9e\uff9f]+/gu, "$1").normalize(form);
