// How a typed text meets a stored one: nobody types an en dash or a curly quote, and few type every Polish letter.

/** Marks that look alike, each beside the one on a keyboard. */
const MARKS = [
  ["\u2010\u2011\u2012\u2013\u2014\u2015\u2212", "-"],
  ["\u201e\u201d\u201c\u201f\u00ab\u00bb", '"'],
  ["\u2019\u2018\u201a\u201b", "'"],
  ["\u00a0\u202f", " "],
] as const;
/** For `translate` in Postgres: what stands for what, letter by letter. */
export const LOOKALIKES = { from: `${MARKS.map(([from]) => from).join("")}\u0141\u0142`, to: `${MARKS.map(([from, to]) => to.repeat(from.length)).join("")}ll` };

/** Any dash as "-", any quotation mark as a straight one. */
export const plainMarks = (text: string) => MARKS.reduce((s, [from, to]) => s.replace(new RegExp(`[${from}]`, "g"), to), text);

/** For searching: also without accents and letter case ("Ciepła – łódź" is "ciepla - lodz"). */
export const fold = (text: string) => plainMarks(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replaceAll("\u0142", "l");
