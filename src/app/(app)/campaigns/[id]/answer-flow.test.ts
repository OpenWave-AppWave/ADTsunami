import { expect, it } from "vitest";
import { flowTo, wholeWords } from "./answer-flow";

const FRAME = 1_000 / 60;
const ANSWER = "Kampania „Zima” wydała 345,50 zł 👩‍👩‍👧 i dała 9 leadów.\n\n- **Wideo** kosztuje najwięcej: https://example.com/oferta?x=1\n- Zdjęcie działa 👍🏽 dobrze\n\n".repeat(12).trim();
const words = (text: string) => text.split(/\s+/).filter(Boolean);

/** Plays `text` in pieces of `size` every `every` ms, as the panel reads them, at 60 frames a second. */
function play(text: string, size: number, every: number) {
  const steps: { at: number; shown: number; known: number }[] = [];
  let shown = 0;
  let since = 0;
  let known = 0;
  let over = 0;
  for (let at = 0; at < 60_000; at += FRAME) {
    const before = known;
    known = Math.min(text.length, size * Math.floor(at / every));
    if (known !== before) since = at;
    if (known === text.length && !over) over = at;
    const next = flowTo(text.slice(0, known), shown, at - since, over > 0);
    if (next !== shown) since = at;
    shown = next;
    steps.push({ at, shown, known });
    if (over && shown === text.length) return { steps, over, end: at };
  }
  throw new Error("never whole");
}

it("shows whole words only, whatever the size of the pieces", () => {
  const all = words(ANSWER);
  for (const [size, every] of [[7, 100], [150, 500], [900, 500]]) {
    for (const { shown } of play(ANSWER, size, every).steps) {
      const now = words(ANSWER.slice(0, shown));
      expect(now).toEqual(all.slice(0, now.length));
    }
  }
});

it("keeps within a second of what has come, without standing still, and ends soon after the last piece", () => {
  const { steps, over, end } = play(ANSWER, 150, 500);
  let moved = 0;
  for (const [i, { at, shown }] of steps.entries()) {
    if (i && shown !== steps[i - 1].shown) moved = at;
    // From the first piece to the last.
    if (at > 600 && at < over) expect(at - moved).toBeLessThan(400);
    const second = steps.findLast((s) => s.at <= at - 1_000);
    if (second) expect(shown).toBeGreaterThanOrEqual(wholeWords(ANSWER.slice(0, second.known), false));
  }
  expect(end - over).toBeLessThan(600);
  // No jumps: a frame brings a few words of 150 characters that came at once.
  expect(Math.max(...steps.slice(1).map(({ shown }, i) => shown - steps[i].shown))).toBeLessThan(40);
});

it("lets a long answer that ended at once be whole within about half a second", () => {
  const { over, end } = play(ANSWER, ANSWER.length, 500);
  expect(end - over).toBeLessThan(600);
});

it("holds back a sign nobody knows the word of yet, and half a word", () => {
  const stands = (text: string) => text.slice(0, wholeWords(text, false));
  expect(stands("One two thr")).toBe("One two");
  expect(stands("One\n- ")).toBe("One");
  expect(stands("One\n- **Vid")).toBe("One");
  expect(stands("One\n- **Video** ")).toBe("One\n- **Video**");
  expect(stands("One \u0301two ")).toBe("One \u0301two");
  expect(stands("Kamp")).toBe("");
  expect(wholeWords("One -", true)).toBe(5);
});

it("is level at once when no frame came for a while, and follows a text that got shorter", () => {
  const text = `${"word ".repeat(400)}end `;
  expect(flowTo(text, 4, 5_000, false)).toBe(text.length - 1);
  expect(flowTo("One two", 20, 16, false)).toBe(7);
});
