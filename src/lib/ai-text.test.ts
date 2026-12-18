import { describe, expect, it } from "vitest";
import { z } from "zod";
import { callCeilingUsd, MAX_PRICE, MODEL_PATTERNS, parseJson, reservationUsd } from "./ai-text";
import { chatJsonBody } from "./openrouter";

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

describe("cost ceilings", () => {
  it("OpenRouter is asked not to route above the ceilings, with zero data retention", () => {
    const body = chatJsonBody({ model: "a/b", system: "s", user: "u", maxTokens: 3000, maxPrice: MAX_PRICE });
    expect(body.provider).toEqual({ zdr: true, max_price: { prompt: 5, completion: 25 } });
    expect(body).toMatchObject({ max_tokens: 3000, response_format: { type: "json_object" }, usage: { include: true } });
    expect(chatJsonBody({ model: "a/b", system: "s", user: "u", maxTokens: 10 }).provider).toEqual({ zdr: true });
  });

  it("one call at the ceilings costs at most its share of the reservation, which grows with maxTokens and the prompt", () => {
    const system = "x".repeat(3000);
    const user = "y".repeat(6000);
    const reserved = reservationUsd(system, user, 3000);
    // The answer: 3,000 prompt tokens and 3,000 output tokens at 5 and 25 USD per million.
    expect(callCeilingUsd(3000, 3000)).toBeCloseTo(0.09, 10);
    // The repair also carries the previous answer (at most maxTokens tokens) and the note.
    expect(reserved).toBeGreaterThan(callCeilingUsd(3000, 3000) + callCeilingUsd(6000, 3000));
    expect(reserved).toBeLessThan(callCeilingUsd(3000, 3000) + callCeilingUsd(6100, 3000));
    expect(reservationUsd(system, user, 8000)).toBeGreaterThan(reserved * 2);
    expect(reservationUsd(system, user + "z".repeat(30_000), 3000)).toBeGreaterThan(reserved + 0.09);
  });
});
