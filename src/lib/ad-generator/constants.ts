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
/** `ad_image.model` and `format` of a member's own photo (feature 022). */
export const UPLOAD = "upload";
/** The smallest side of a photo Meta's placements take without blurring it. */
export const MIN_PHOTO_SIDE = 600;
/** Far above what an ad shows; a small file can declare a picture that no teammate's browser could open. */
export const MAX_PHOTO_SIDE = 8000;
export const MAX_PHOTO_PIXELS = 40_000_000;
/** Meta takes 30 MB, but Zernio a request of 4,485,000 bytes with the picture in base64; the browser makes larger photos fit. */
export const MAX_PHOTO = 3_300_000;
export const COPY_ESTIMATE_USD = 0.1;
export const DEFAULT_BUDGET_USD = 20;
