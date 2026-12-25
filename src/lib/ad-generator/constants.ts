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
/** The highest number of a text in a version: the AI writes 5 at most, and the member's own stands beside them. */
export const LAST_TEXT = 5;
export const COPY_ESTIMATE_USD = 0.1;
export const DEFAULT_BUDGET_USD = 20;

// ---- A member's own video for an ad (feature 022)

/**
 * Meta takes 4 GB and 241 minutes; ours are what a small server can hold and send: the file and its copy without
 * metadata lie on the volume together, and the whole of it goes to Meta while a publish runs.
 */
export const MAX_VIDEO_BYTES = 200 * 1024 ** 2;
export const MAX_VIDEO_SECONDS = 240;
/** Meta's smallest video (Ads Guide). */
export const MIN_VIDEO_SECONDS = 1;
export const MIN_VIDEO_SIDE = 120;
/** From 9:16 to 1.91:1, the shapes Meta's placements show, with 3% for sizes rounded to whole blocks. */
export const VIDEO_SHAPES = { narrowest: 0.97 * (9 / 16), widest: 1.03 * 1.91 } as const;
/** All own videos of the team together. */
export const TEAM_VIDEO_BYTES = 2 * 1024 ** 3;
/** What a browser calls MP4 and MOV; the file itself decides. */
export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

/** An own video as the pages show it: `coverId` is its poster (an `ad_image`), once it is ready. */
export type OwnVideo = { id: string; status: "uploading" | "checking" | "ready" | "refused"; error: string | null; durationMs: number | null; coverId: string | null };
