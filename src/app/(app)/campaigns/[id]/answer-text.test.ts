import { expect, it } from "vitest";
import { answerBlocks } from "./answer-text";

it("tells paragraphs and lists of an answer apart, also half written", () => {
  expect(answerBlocks("First line\nsecond line\n\nNext\n- one\n\n- two\nAfter\n-")).toEqual([
    { list: false, lines: ["First line", "second line"] },
    { list: false, lines: ["Next"] },
    { list: true, lines: ["one", "two"] },
    { list: false, lines: ["After", "-"] },
  ]);
  expect(answerBlocks("")).toEqual([]);
});
