import { randomUUID } from "node:crypto";
import { z } from "zod";
import { refused } from "@/lib/openrouter";
import { readCapped } from "@/lib/read-capped";

/**
 * The only way ADTsunami talks to Runware (feature 006): fixed host, an allow-list of task types, the key in the
 * Authorization header, bounded time and size. Test hook: RUNWARE_API_URL replaces the host only when its host is
 * ADS_TEST_HOST (the fake server), like the Meta and Zernio hosts.
 */
const DEFAULT_URL = "https://api.runware.ai/v1";
const TASKS = ["authentication", "textInference", "imageInference", "getResponse"] as const;
type TaskType = (typeof TASKS)[number];
const MAX_BODY = 5 * 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;

export function runwareUrl(env: Record<string, string | undefined> = process.env): string {
  const { RUNWARE_API_URL: url, ADS_TEST_HOST: host } = env;
  if (!url) return DEFAULT_URL;
  if (!host || new URL(url).hostname !== host) throw new Error("RUNWARE_API_URL must point at ADS_TEST_HOST");
  return url;
}

/** `free`: Runware itself said that the task did not run. Without it nobody knows, and its cost is counted. */
export type RunwareError = { code: string; retryable: boolean; retryAfterMs?: number; free?: true };
export type RunwareOutcome<T> = { ok: true; value: T } | { ok: false; error: RunwareError };

const errorItem = z.object({ code: z.string().max(100).optional(), retryable: z.boolean().optional(), retryAfter: z.number().optional(), taskUUID: z.string().optional() });
const envelope = z.object({ data: z.array(z.record(z.string(), z.unknown())).optional(), errors: z.array(errorItem).optional() });

/** Sends tasks of allowed types; returns `data` items or the first error, mapped to codes the app shows. */
export async function runTasks(key: string, tasks: { taskType: TaskType; [k: string]: unknown }[], timeoutMs = 60_000): Promise<RunwareOutcome<Record<string, unknown>[]>> {
  for (const task of tasks) if (!TASKS.includes(task.taskType)) throw new Error(`Runware task ${task.taskType} is not allowed`);
  let response: Response;
  try {
    response = await fetch(runwareUrl(), {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(tasks),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, error: { code: error instanceof DOMException && error.name === "TimeoutError" ? "runware_timeout" : "runware_unavailable", retryable: true } };
  }
  const read = await readCapped(response, MAX_BODY);
  const text = read ? read.toString("utf8") : "";
  if (read === false) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  let parsed: z.infer<typeof envelope> | null = null;
  try {
    const result = envelope.safeParse(JSON.parse(text));
    parsed = result.success ? result.data : null;
  } catch {
    parsed = null;
  }
  const first = parsed?.errors?.[0];
  if (first || !response.ok) {
    const status = response.status;
    const code =
      status === 401 || status === 403 ? "runware_key_refused"
      : status === 402 ? "runware_balance"
      : status === 429 ? "rate_limited"
      : first?.code === "rejectedContent" || first?.code === "invalidProviderContent" ? "runware_content_refused"
      : status >= 500 ? "runware_unavailable"
      : `runware_${first?.code ?? `http_${status}`}`.slice(0, 100);
    const retryable = first?.retryable ?? (status === 429 || status >= 500);
    // Refused before it ran, or the task's own error. A refused read of a task (`getResponse`) says nothing about the task.
    const free = (first !== undefined && status <= 400) || (refused(status) && !tasks.some((t) => t.taskType === "getResponse"));
    return { ok: false, error: { code, retryable, ...(free && { free }), ...(first?.retryAfter !== undefined && { retryAfterMs: first.retryAfter * 1000 }) } };
  }
  if (!parsed?.data) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  return { ok: true, value: parsed.data };
}

/** Checks a key without generating anything. */
export async function verifyKey(key: string): Promise<RunwareOutcome<null>> {
  const result = await runTasks(key, [{ taskType: "authentication", apiKey: key }], 15_000);
  return result.ok ? { ok: true, value: null } : result;
}

const textItem = z.object({ taskUUID: z.string().optional(), status: z.string().optional(), text: z.string().max(200_000).optional(), cost: z.number().nonnegative().max(1000).optional().catch(undefined) });
// A full copy package can take the model several minutes: Runware's sync wait ends at 120 s, so the task is queued and
// read back until it ends (an HTTP request to ADTsunami stays open meanwhile; the member may leave the page).
const TEXT_WAIT_MS = 6 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type TextOptions = { waitMs?: number; pollMs?: number };

/** One LLM completion; `images` (data URIs) let the model look at a reference ad. Queued (async) and polled. */
export async function textInference(
  key: string,
  input: { model: string; system: string; user: string; maxTokens: number; images?: string[] },
  options: TextOptions = {},
): Promise<RunwareOutcome<{ text: string; cost: number | null }>> {
  const taskUUID = randomUUID();
  const done = (items: Record<string, unknown>[]): RunwareOutcome<{ text: string; cost: number | null }> | null => {
    const item = items.map((v) => textItem.safeParse(v)).find((p) => p.success && (p.data.taskUUID ?? taskUUID) === taskUUID);
    if (!item?.success) return null;
    if (item.data.status === "error") return { ok: false, error: { code: "runware_invalid_response", retryable: true, free: true } };
    return item.data.text !== undefined ? { ok: true, value: { text: item.data.text, cost: item.data.cost ?? null } } : null;
  };
  const queued = await runTasks(
    key,
    [
      {
        taskType: "textInference",
        taskUUID,
        model: input.model,
        messages: [{ role: "user", content: input.user }],
        settings: { systemPrompt: input.system, maxTokens: input.maxTokens },
        ...(input.images?.length && { inputs: { images: input.images } }),
        deliveryMethod: "async",
        includeCost: true,
      },
    ],
    30_000,
  );
  if (!queued.ok) return queued;
  const immediate = done(queued.value);
  if (immediate) return immediate;
  const deadline = Date.now() + (options.waitMs ?? TEXT_WAIT_MS);
  let pause = options.pollMs ?? 2_000;
  while (Date.now() < deadline) {
    await sleep(pause);
    pause = Math.min(pause * 1.5, options.pollMs ?? 5_000);
    const polled = await runTasks(key, [{ taskType: "getResponse", taskUUID }], 30_000);
    // A failed read is tried again until the deadline; a refusal of the task itself ends it.
    if (!polled.ok) {
      if (polled.error.retryable) continue;
      return polled;
    }
    const result = done(polled.value);
    if (result) return result;
  }
  return { ok: false, error: { code: "runware_timeout", retryable: true } };
}

export type ImageRequest = { taskUUID: string; model: string; prompt: string; width: number; height: number; references: string[] };

/** Queues one image (async delivery): the result is read later with `imageResult` by the same taskUUID. */
export async function startImage(key: string, request: ImageRequest): Promise<RunwareOutcome<null>> {
  const result = await runTasks(key, [
    {
      taskType: "imageInference",
      taskUUID: request.taskUUID,
      model: request.model,
      positivePrompt: request.prompt,
      width: request.width,
      height: request.height,
      numberResults: 1,
      outputType: "URL",
      outputFormat: "JPG",
      includeCost: true,
      deliveryMethod: "async",
      ...(request.references.length && { inputs: { referenceImages: request.references } }),
    },
  ]);
  // A re-sent task is reported as a conflict: it is already queued and is not billed twice.
  if (!result.ok && result.error.code === "runware_conflictTaskUUID") return { ok: true, value: null };
  return result.ok ? { ok: true, value: null } : result;
}

// A seed or a cost outside what its column holds is not known: the image itself is still good.
const imageItem = z.object({ taskUUID: z.string(), imageURL: z.string().max(4000).optional(), seed: z.number().int().optional().catch(undefined), cost: z.number().nonnegative().max(1000).optional().catch(undefined), status: z.string().optional() });

/** The finished image of a task, or null while it is still running. */
export async function imageResult(key: string, taskUUID: string): Promise<RunwareOutcome<{ url: string; seed: number | null; cost: number | null } | null>> {
  const result = await runTasks(key, [{ taskType: "getResponse", taskUUID }], 30_000);
  if (!result.ok) return result;
  const item = result.value.map((v) => imageItem.safeParse(v)).find((p) => p.success && p.data.taskUUID === taskUUID);
  if (!item?.success || !item.data.imageURL) return { ok: true, value: null };
  return { ok: true, value: { url: item.data.imageURL, seed: item.data.seed ?? null, cost: item.data.cost ?? null } };
}

const IMAGE_TYPES: Record<string, true> = { "image/jpeg": true, "image/png": true, "image/webp": true };

/** Downloads a generated image from Runware's hosts only (https, ≤ 20 MB, image types). */
export async function downloadImage(url: string, env: Record<string, string | undefined> = process.env): Promise<RunwareOutcome<{ bytes: Buffer; type: string }>> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  }
  const runwareHost = parsed.protocol === "https:" && /(^|\.)runware\.ai$/.test(parsed.hostname);
  const testHost = Boolean(env.ADS_TEST_HOST) && parsed.hostname === env.ADS_TEST_HOST;
  if (!runwareHost && !testHost) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  let response: Response;
  try {
    response = await fetch(parsed, { redirect: "error", signal: AbortSignal.timeout(60_000) });
  } catch {
    return { ok: false, error: { code: "runware_unavailable", retryable: true } };
  }
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!response.ok || !IMAGE_TYPES[type]) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  const bytes = await readCapped(response, MAX_IMAGE);
  if (bytes === null) return { ok: false, error: { code: "runware_unavailable", retryable: true } };
  if (!bytes) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  return { ok: true, value: { bytes, type } };
}
