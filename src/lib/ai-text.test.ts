import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MODEL_PATTERNS, parseJson } from "./ai-text";

describe("model ids", () => {
  it("checks each provider's format", () => {
    expect(MODEL_PATTERNS.runware.test("anthropic:claude@sonnet-4.6")).toBe(true);
    expect(MODEL_PATTERNS.runware.test("google/gemini-3.8-flash")).toBe(false);
    expect(MODEL_PATTERNS.runware.test("Anthropic:claude")).toBe(false);
    expect(MODEL_PATTERNS.openrouter.test("google/gemini-3.8-flash")).toBe(true);
    expect(MODEL_PATTERNS.openrouter.test("openai/gpt-5.5:free")).toBe(true);
    expect(MODEL_PATTERNS.openrouter.test("anthropic:claude@sonnet-4.6")).toBe(false);
    expect(MODEL_PATTERNS.openrouter.test("a/b c")).toBe(false);
  });
});

describe("parseJson", () => {
  const schema = z.object({ focus: z.string() });
  it("reads one JSON object, with a ```json fence tolerated", () => {
    expect(parseJson('{"focus":"x"}', schema)).toEqual({ focus: "x" });
    expect(parseJson('```json\n{"focus":"x"}\n```', schema)).toEqual({ focus: "x" });
  });
  it("is null for prose or the wrong shape", () => {
    expect(parseJson("Sure! Here it is", schema)).toBeNull();
    expect(parseJson('{"focus":1}', schema)).toBeNull();
  });
});
