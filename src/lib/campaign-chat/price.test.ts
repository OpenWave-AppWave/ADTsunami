import { expect, it } from "vitest";
import { ceilingOf, costOf } from "./price";

it("charges each kind of token at its own price", () => {
  const million = 1e6;
  const none = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  const of = (model: Parameters<typeof costOf>[0]) => (["input", "cacheWrite", "cacheRead", "output"] as const).map((kind) => costOf(model, { ...none, [kind]: million }));
  expect(of("anthropic:claude@opus-5.6")).toEqual([4, 5, 0.2, 20]);
  expect(of("anthropic:claude@opus-5.5")).toEqual([4, 5, 0.2, 20]);
  expect(of("anthropic:claude@sonnet-5.5")).toEqual([2, 2.5, 0.2, 10]);
  // A second question within five minutes: the data come from the cache.
  expect(costOf("anthropic:claude@opus-5.6", { input: 100, cacheWrite: 1000, cacheRead: 13_000, output: 2000 })).toBeCloseTo(0.0004 + 0.005 + 0.0026 + 0.04, 10);
});

it("reserves at least what the dearest answer costs", () => {
  // 60,000 characters of data at a token for every two, four pictures, 8,000 tokens written.
  expect(ceilingOf("anthropic:claude@opus-5.6", 60_000, 4)).toBeCloseTo(0.15 + 0.09568 + 0.16, 10);
  expect(ceilingOf("anthropic:claude@opus-5.6", 60_000, 4)).toBeGreaterThan(costOf("anthropic:claude@opus-5.6", { input: 0, cacheWrite: 30_000, cacheRead: 0, output: 8000 }));
});
