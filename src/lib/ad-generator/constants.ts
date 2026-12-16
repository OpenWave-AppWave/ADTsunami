// Client-safe constants of the ad generator (no server imports): pages and client components read them from here.

export const TEXT_MODEL = "anthropic:claude@sonnet-4.6";
// Prices from research.md (2026-12, ~1080 px); the first model is the default.
export const IMAGE_MODELS = [
  { id: "google:gemini-nano-banana@3", priceUsd: 0.05, maxRefs: 14 },
  { id: "bytedance:seedream@5.5", priceUsd: 0.028, maxRefs: 10 },
  { id: "bfl:flux@3.1-image", priceUsd: 0.03, maxRefs: 10 },
  { id: "alibaba:qwen-image@3.0-pro", priceUsd: 0.075, maxRefs: 3 },
] as const;
export const FORMATS = { square: { width: 1080, height: 1080 }, portrait: { width: 1080, height: 1350 }, story: { width: 1080, height: 1920 } } as const;
export type Format = keyof typeof FORMATS;
export const COPY_ESTIMATE_USD = 0.1;
export const DEFAULT_BUDGET_USD = 20;
