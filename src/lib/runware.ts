import { randomUUID } from "node:crypto";
import { z } from "zod";
import { refused } from "@/lib/openrouter";
import { readCapped } from "@/lib/read-capped";
import { readEvents } from "@/lib/sse";
import { providerCode } from "@/lib/storable";

/**
 * The only way ADTsunami talks to Runware (feature 006): fixed host, an allow-list of addresses and of task types, the key
 * in the Authorization header, bounded time and size. Test hook: RUNWARE_API_URL replaces the host only when its host is
 * ADS_TEST_HOST (the fake server), like the Meta and Zernio hosts.
 */
const DEFAULT_URL = "https://api.runware.ai/v1";
/** Runware's own tasks, and Claude in Anthropic's format (feature 033). */
const PATHS = { tasks: "", messages: "/messages" } as const;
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
export type RunwareError = { code: string; retryable: boolean; retryAfterMs?: number; free?: true; /** What it reported to have charged all the same. */ cost?: number };
export type RunwareOutcome<T> = { ok: true; value: T } | { ok: false; error: RunwareError };

const errorItem = z.object({ code: providerCode, retryable: z.boolean().optional(), retryAfter: z.number().optional(), taskUUID: z.string().optional() });
const envelope = z.object({ data: z.array(z.record(z.string(), z.unknown())).optional(), errors: z.array(errorItem).optional() });

type Task = { taskType: TaskType; [k: string]: unknown };

/** The only request to Runware, to one of its two addresses. */
async function send(key: string, path: keyof typeof PATHS, body: object, timeoutMs: number, signal?: AbortSignal): Promise<RunwareOutcome<Response>> {
  // Given up before anything was sent: nothing ran.
  if (signal?.aborted) return { ok: false, error: { code: "runware_unavailable", retryable: false, free: true } };
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(`${runwareUrl()}${PATHS[path]}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return { ok: true, value: response };
  } catch (error) {
    return { ok: false, error: { code: error instanceof DOMException && error.name === "TimeoutError" ? "runware_timeout" : "runware_unavailable", retryable: true } };
  }
}

/** Tasks of allowed types. */
async function post(key: string, tasks: Task[], timeoutMs: number, signal?: AbortSignal): Promise<RunwareOutcome<Response>> {
  for (const task of tasks) if (!TASKS.includes(task.taskType)) throw new Error(`Runware task ${task.taskType} is not allowed`);
  return send(key, "tasks", tasks, timeoutMs, signal);
}

/** An error of Runware's as a code the app shows. */
function refusalOf(status: number, first: z.infer<typeof errorItem> | undefined, tasks: Task[]): { ok: false; error: RunwareError } {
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

/** The `data` items of an answer, or its first error. */
async function itemsOf(response: Response, tasks: Task[]): Promise<RunwareOutcome<Record<string, unknown>[]>> {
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
  if (first || !response.ok) return refusalOf(response.status, first, tasks);
  if (!parsed?.data) return { ok: false, error: { code: "runware_invalid_response", retryable: false } };
  return { ok: true, value: parsed.data };
}

/** Sends tasks of allowed types; returns `data` items or the first error, mapped to codes the app shows. */
export async function runTasks(key: string, tasks: Task[], timeoutMs = 60_000): Promise<RunwareOutcome<Record<string, unknown>[]>> {
  const answer = await post(key, tasks, timeoutMs);
  return answer.ok ? itemsOf(answer.value, tasks) : answer;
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

/** `onText`: called with everything written so far, each time more of it arrives. */
type TextOptions = { waitMs?: number; pollMs?: number; onText?: (text: string) => void; signal?: AbortSignal };
type TextOutcome = RunwareOutcome<{ text: string; cost: number | null }>;

const MAX_TEXT = 200_000;
// `cost` comes with the last event of a stream only (`includeCost`).
const textEvent = z.object({ delta: z.object({ text: z.string().optional() }).optional(), cost: textItem.shape.cost, errors: z.array(errorItem).optional() });

/** Reads a completion that arrives in pieces. One that broke off with some text written is not free; what it cost is known only when Runware said so. */
async function streamedText(response: Response, task: Task, onText: (text: string) => void): Promise<TextOutcome> {
  let text = "";
  let cost: number | null = null;
  let failed: z.infer<typeof errorItem> | undefined;
  const end = await readEvents(response.body, (event) => {
    const { delta, errors, cost: charged } = textEvent.parse(event);
    failed ??= errors?.[0];
    cost = charged ?? cost;
    if (!delta?.text) return;
    text += delta.text;
    if (text.length > MAX_TEXT) throw new Error("too long");
    onText(text);
  });
  if (!failed && end === "whole") return { ok: true, value: { text, cost } };
  const { free, ...error }: RunwareError = failed ? refusalOf(response.status, failed, [task]).error : { code: end === "timeout" ? "runware_timeout" : "runware_unavailable", retryable: true };
  return { ok: false, error: { ...error, ...(free && !text && { free }), ...(cost !== null && { cost }) } };
}

/**
 * One LLM completion; `images` (data URIs) let the model look at a reference ad. With `onText` it is streamed, else
 * queued (async) and polled: Runware charges both the same.
 */
export async function textInference(
  key: string,
  input: { model: string; system: string; user: string; maxTokens: number; images?: string[] },
  options: TextOptions = {},
): Promise<TextOutcome> {
  const taskUUID = randomUUID();
  const done = (items: Record<string, unknown>[]): TextOutcome | null => {
    const item = items.map((v) => textItem.safeParse(v)).find((p) => p.success && (p.data.taskUUID ?? taskUUID) === taskUUID);
    if (!item?.success) return null;
    if (item.data.status === "error") return { ok: false, error: { code: "runware_invalid_response", retryable: true, free: true } };
    return item.data.text !== undefined ? { ok: true, value: { text: item.data.text, cost: item.data.cost ?? null } } : null;
  };
  const { onText, signal } = options;
  const task: Task = {
    taskType: "textInference",
    taskUUID,
    model: input.model,
    messages: [{ role: "user", content: input.user }],
    settings: { systemPrompt: input.system, maxTokens: input.maxTokens },
    ...(input.images?.length && { inputs: { images: input.images } }),
    deliveryMethod: onText ? "stream" : "async",
    includeCost: true,
  };
  if (onText) {
    const answer = await post(key, [task], options.waitMs ?? TEXT_WAIT_MS, signal);
    if (!answer.ok) return answer;
    if (answer.value.headers.get("content-type")?.startsWith("text/event-stream")) return streamedText(answer.value, task, onText);
    // Refused before it began, as an ordinary answer.
    const items = await itemsOf(answer.value, [task]);
    return items.ok ? (done(items.value) ?? { ok: false, error: { code: "runware_invalid_response", retryable: false } }) : items;
  }
  const queued = await runTasks(key, [task], 30_000);
  if (!queued.ok) return queued;
  const immediate = done(queued.value);
  if (immediate) return immediate;
  const deadline = Date.now() + (options.waitMs ?? TEXT_WAIT_MS);
  let pause = options.pollMs ?? 2_000;
  while (Date.now() < deadline && !signal?.aborted) {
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

// ---- Claude in Anthropic's format (feature 033)

type Cached = { cache_control?: { type: "ephemeral" } };
export type MessageBlock = ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } }) & Cached;
export type Message = { role: "user" | "assistant"; content: MessageBlock[] };
/** Tokens by what they are charged as. */
export type Usage = { input: number; cacheWrite: number; cacheRead: number; output: number };
export type MessageOutcome =
  /** `usage`: null when the provider did not say all of it. */
  | { ok: true; value: { text: string; stop: string | null; usage: Usage | null; cost: number | null } }
  /** `usage`: what went in, once it had begun; nobody knows what came out. */
  | { ok: false; error: RunwareError & { usage?: Omit<Usage, "output"> } };

const count = z.number().int().nonnegative().max(1e9).nullish().catch(undefined);
const messageUsage = z.object({ input_tokens: count, cache_creation_input_tokens: count, cache_read_input_tokens: count, output_tokens: count, cost: textItem.shape.cost }).nullish().catch(undefined);
const messageError = z.object({ type: providerCode }).optional().catch(undefined);
const messageEvent = z.object({
  type: z.string(),
  message: z.object({ usage: messageUsage }).optional().catch(undefined),
  delta: z.object({ type: z.string().optional(), text: z.string().optional(), stop_reason: z.string().nullish() }).optional().catch(undefined),
  usage: messageUsage,
  error: messageError,
});
const messageRefusal = z.object({ error: messageError, errors: z.array(errorItem).optional().catch(undefined) });
/** The HTTP status an error stands for that comes inside a stream. */
const ERROR_STATUS: Record<string, number> = { authentication_error: 401, billing_error: 402, permission_error: 403, rate_limit_error: 429, api_error: 500, timeout_error: 504, overloaded_error: 529 };
// "The API is temporarily overloaded" (platform.claude.com/docs/en/api/errors): turned away, so before an answer began nothing ran. Any other 5xx may have.
const OVERLOADED = "overloaded_error";
// It thinks without a word before it writes; the pings between are not promised.
const MESSAGE_IDLE_MS = 2 * 60_000;

/**
 * One answer of a Claude model, streamed (platform.claude.com/docs/en/build-with-claude/streaming). It is given no tools,
 * so all it can do is write. `onText`: called with everything written so far.
 */
export async function messages(key: string, input: { model: string; system: string; messages: Message[]; maxTokens: number }, { onText = () => {}, signal, waitMs = TEXT_WAIT_MS }: Pick<TextOptions, "onText" | "signal" | "waitMs"> = {}): Promise<MessageOutcome> {
  const answer = await send(key, "messages", { model: input.model, max_tokens: input.maxTokens, stream: true, output_config: { effort: "medium" }, system: input.system, messages: input.messages }, waitMs, signal);
  if (!answer.ok) return answer;
  const response = answer.value;
  if (!response.ok) {
    const read = await readCapped(response, MAX_BODY);
    let refusal: z.infer<typeof messageRefusal> = {};
    try {
      refusal = messageRefusal.parse(JSON.parse(read ? read.toString("utf8") : ""));
    } catch {
      // No JSON: the status says enough.
    }
    const { error } = refusalOf(response.status, refusal.errors?.[0] ?? (refusal.error?.type ? { code: refusal.error.type } : undefined), []);
    return { ok: false, error: { ...error, ...((response.status === 529 || (response.status === 503 && refusal.error?.type === OVERLOADED)) && { free: true }) } };
  }
  let text = "";
  let stop: string | null = null;
  let begun = false;
  let failed: string | undefined;
  let cost: number | null = null;
  let given = null as Omit<Usage, "output"> | null;
  let output = null as number | null;
  const end = await readEvents(
    response.body,
    (event) => {
      const { type, message, delta, usage, error } = messageEvent.parse(event);
      begun ||= type === "message_start";
      // Counts are of the whole answer so far: a later one takes the place of the one before.
      const said = message?.usage ?? usage;
      const went = said?.input_tokens ?? given?.input;
      if (went !== undefined) given = { input: went, cacheWrite: said?.cache_creation_input_tokens ?? given?.cacheWrite ?? 0, cacheRead: said?.cache_read_input_tokens ?? given?.cacheRead ?? 0 };
      // What `message_start` says of the output is only its first token.
      if (type === "message_delta") output = said?.output_tokens ?? output;
      cost = said?.cost ?? cost;
      stop = delta?.stop_reason ?? stop;
      if (type === "error") failed = error?.type ?? "unknown";
      if (type === "error" || type === "message_stop") return "last";
      if (delta?.type !== "text_delta" || !delta.text) return;
      text += delta.text;
      if (text.length > MAX_TEXT) throw new Error("too long");
      onText(text);
    },
    { idleMs: MESSAGE_IDLE_MS },
  );
  if (!failed && end === "whole") return { ok: true, value: { text, stop, usage: given && output !== null ? { ...given, output } : null, cost } };
  const { free, ...error }: RunwareError = failed ? refusalOf(ERROR_STATUS[failed] ?? 400, { code: failed }, []).error : { code: end === "timeout" ? "runware_timeout" : "runware_unavailable", retryable: true };
  return { ok: false, error: { ...error, ...((free || failed === OVERLOADED) && !begun && !text && { free: true }), ...(cost !== null && { cost }), ...(given && { usage: given }) } };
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
