// Feature 033, FR-014, pure: how much of an answer that comes in pieces is on the screen, so that it flows word by word.

/** What waits is gone by about two thirds after so many seconds: the more of it, the faster it flows. */
const WRITTEN_S = 0.45;
/** Nothing more comes, so the rest hurries. */
const OVER_S = 0.1;
/** At least so many characters a second, or the last words would creep in. */
const SLOWEST = 40;
const SLOWEST_OVER = 400;
/** No frame for so long: the tab was hidden, and nobody waits for words to flow in. */
const STOOD_STILL_MS = 1_000;

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Whether a whole word ends right before `at`. A lone sign (the dash of a list, `**`) waits for the word after it. */
function endsWord(text: string, at: number) {
  if (!/\s/.test(text[at])) return false;
  let start = at;
  while (start > 0 && !/\s/.test(text[start - 1])) start -= 1;
  // The gap itself may carry a mark: then it belongs to one character with it.
  return /[\p{L}\p{N}]/u.test(text.slice(start, at)) && GRAPHEMES.segment(text.slice(at - 1, at + 3)).containing(1)?.index === 1;
}

/** As much of an answer as can stand: all of it once it is `over`, else up to its last whole word. */
export function wholeWords(text: string, over: boolean): number {
  if (over) return text.length;
  for (let at = text.length - 1; at > 0; at--) if (endsWord(text, at)) return at;
  return 0;
}

/** How much of `text` to show when `shown` characters of it have stood for `ms`. */
export function flowTo(text: string, shown: number, ms: number, over: boolean): number {
  const most = wholeWords(text, over);
  const waiting = most - shown;
  if (waiting <= 0) return Math.min(shown, text.length);
  const pace = Math.max(waiting / (over ? OVER_S : WRITTEN_S), over ? SLOWEST_OVER : SLOWEST);
  const reach = shown + Math.floor((pace * ms) / 1_000);
  if (ms >= STOOD_STILL_MS || reach >= most) return most;
  for (let at = reach; at > shown; at--) if (endsWord(text, at)) return at;
  return shown;
}
