import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadImage, imageResult, runTasks, runwareUrl, startImage, textInference } from "./runware";

afterEach(() => vi.unstubAllGlobals());
const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("runwareUrl (test hook)", () => {
  it("uses Runware's host unless the fake server is configured", () => {
    expect(runwareUrl({})).toBe("https://api.runware.ai/v1");
    expect(runwareUrl({ RUNWARE_API_URL: "http://fake-ads:3002/runware", ADS_TEST_HOST: "fake-ads" })).toBe("http://fake-ads:3002/runware");
    expect(() => runwareUrl({ RUNWARE_API_URL: "https://evil.example/v1", ADS_TEST_HOST: "fake-ads" })).toThrow();
    expect(() => runwareUrl({ RUNWARE_API_URL: "https://evil.example/v1" })).toThrow();
  });
});

describe("runTasks", () => {
  it("refuses task types outside the allow-list before sending", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(runTasks("k", [{ taskType: "mediaStorage" as "authentication" }])).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the key as a bearer token and maps errors to codes", async () => {
    const fetch = answer(401, { errors: [{ code: "invalidApiKey" }] });
    vi.stubGlobal("fetch", fetch);
    expect(await runTasks("secret-key", [{ taskType: "authentication" }])).toEqual({ ok: false, error: { code: "runware_key_refused", retryable: false, free: true } });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
    vi.stubGlobal("fetch", answer(400, { errors: [{ code: "rejectedContent", retryable: false }] }));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toMatchObject({ ok: false, error: { code: "runware_content_refused" } });
    vi.stubGlobal("fetch", answer(429, { errors: [{ code: "serviceOverloaded", retryable: true, retryAfter: 7 }] }));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toEqual({ ok: false, error: { code: "rate_limited", retryable: true, free: true, retryAfterMs: 7000 } });
    // A code that is no plain word goes nowhere: neither into the database nor into the log.
    for (const code of ["bad\0code", "two\nlines", "x".repeat(200)]) {
      vi.stubGlobal("fetch", answer(400, { errors: [{ code }] }));
      expect(await runTasks("k", [{ taskType: "imageInference" }])).toEqual({ ok: false, error: { code: "runware_http_400", retryable: false, free: true } });
    }
    vi.stubGlobal("fetch", answer(402, {}));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toMatchObject({ ok: false, error: { code: "runware_balance" } });
  });
});

describe("tasks", () => {
  /** Runware's answers in turn, each echoing the task UUID the request sent. */
  const answers = (...rows: Record<string, unknown>[]) =>
    vi.fn(async (_url: string, init: RequestInit) => {
      const [task] = JSON.parse(init.body as string) as { taskUUID: string }[];
      return new Response(JSON.stringify({ data: [{ taskUUID: task.taskUUID, ...(rows.shift() ?? { status: "processing" }) }] }), { status: 200 });
    });
  const input = { model: "anthropic:claude@sonnet-4.6", system: "rules", user: "brief", maxTokens: 6000 };

  it("queues the text task, reads it back until it ends, and returns the text and cost", async () => {
    const fetch = answers({ status: "processing" }, { status: "processing" }, { status: "success", text: "{}", cost: 0.012 });
    vi.stubGlobal("fetch", fetch);
    expect(await textInference("k", input, { pollMs: 1 })).toEqual({ ok: true, value: { text: "{}", cost: 0.012 } });
    const bodies = fetch.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string)[0]);
    expect(bodies[0]).toMatchObject({ taskType: "textInference", deliveryMethod: "async", settings: { systemPrompt: "rules", maxTokens: 6000 }, messages: [{ role: "user", content: "brief" }] });
    expect(bodies.slice(1).map((b) => [b.taskType, b.taskUUID])).toEqual([
      ["getResponse", bodies[0].taskUUID],
      ["getResponse", bodies[0].taskUUID],
    ]);
  });

  it("takes a text that came back with the acknowledgement, and gives up after the wait", async () => {
    vi.stubGlobal("fetch", answers({ text: "{}", cost: 0.01 }));
    expect(await textInference("k", input)).toEqual({ ok: true, value: { text: "{}", cost: 0.01 } });
    vi.stubGlobal("fetch", answers());
    expect(await textInference("k", input, { waitMs: 20, pollMs: 5 })).toEqual({ ok: false, error: { code: "runware_timeout", retryable: true } });
  });

  /** A streamed answer cut into pieces of a few bytes, so that lines and letters break anywhere. */
  const streamed = (...lines: string[]) => {
    const bytes = new TextEncoder().encode(lines.map((line) => `${line}\n\n`).join(""));
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
        controller.close();
      },
    });
    return vi.fn(async () => new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } }));
  };
  const piece = (text: string) => `data: ${JSON.stringify({ delta: { text }, finishReason: null })}`;

  it("streams the text to whoever follows it, with the cost from the last event", async () => {
    const fetch = streamed(": ping", `data: ${JSON.stringify({ delta: { reasoningContent: "hm" } })}`, piece("Zażó"), piece("łć"), `data: ${JSON.stringify({ delta: {}, finishReason: "stop", cost: 0.031 })}`, "data: [DONE]");
    vi.stubGlobal("fetch", fetch);
    const seen: string[] = [];
    expect(await textInference("k", input, { onText: (text) => seen.push(text) })).toEqual({ ok: true, value: { text: "Zażółć", cost: 0.031 } });
    expect(seen).toEqual(["Zażó", "Zażółć"]);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)[0]).toMatchObject({ deliveryMethod: "stream", includeCost: true });
  });

  it("does not take a stream for whole that was cut off, refused on the way, or never began", async () => {
    const onText = () => {};
    vi.stubGlobal("fetch", streamed(piece("Zaż")));
    expect(await textInference("k", input, { onText })).toEqual({ ok: false, error: { code: "runware_unavailable", retryable: true } });
    vi.stubGlobal("fetch", streamed(piece("Zaż"), `data: ${JSON.stringify({ errors: [{ code: "rejectedContent" }] })}`));
    // Some of it was written: not free, and at what it is said to have cost when it is said.
    expect(await textInference("k", input, { onText })).toEqual({ ok: false, error: { code: "runware_content_refused", retryable: false } });
    vi.stubGlobal("fetch", streamed(piece("Zaż"), `data: ${JSON.stringify({ errors: [{ code: "rejectedContent" }], cost: 0.02 })}`));
    expect(await textInference("k", input, { onText })).toEqual({ ok: false, error: { code: "runware_content_refused", retryable: false, cost: 0.02 } });
    vi.stubGlobal("fetch", streamed(`data: ${JSON.stringify({ errors: [{ code: "rejectedContent" }] })}`));
    expect(await textInference("k", input, { onText })).toMatchObject({ ok: false, error: { code: "runware_content_refused", free: true } });
    vi.stubGlobal("fetch", answer(402, { errors: [{ code: "insufficientCredits" }] }));
    expect(await textInference("k", input, { onText })).toMatchObject({ ok: false, error: { code: "runware_balance", free: true } });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await textInference("k", input, { onText, signal: AbortSignal.abort() })).toMatchObject({ ok: false, error: { free: true } });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("queues images asynchronously and treats a re-sent task as queued", async () => {
    vi.stubGlobal("fetch", answer(200, { data: [{ taskType: "imageInference", taskUUID: "u1", status: "processing" }] }));
    expect(await startImage("k", { taskUUID: "u1", model: "m", prompt: "p", width: 1080, height: 1350, references: [] })).toEqual({ ok: true, value: null });
    vi.stubGlobal("fetch", answer(400, { errors: [{ code: "conflictTaskUUID", taskUUID: "u1" }] }));
    expect(await startImage("k", { taskUUID: "u1", model: "m", prompt: "p", width: 1080, height: 1350, references: [] })).toEqual({ ok: true, value: null });
  });

  it("reads a finished image, or null while it runs", async () => {
    vi.stubGlobal("fetch", answer(200, { data: [{ taskUUID: "u1", status: "processing" }] }));
    expect(await imageResult("k", "u1")).toEqual({ ok: true, value: null });
    vi.stubGlobal("fetch", answer(200, { data: [{ taskUUID: "u1", imageURL: "https://im.runware.ai/image/a.jpg", seed: 4, cost: 0.05 }] }));
    expect(await imageResult("k", "u1")).toEqual({ ok: true, value: { url: "https://im.runware.ai/image/a.jpg", seed: 4, cost: 0.05 } });
  });
});

describe("downloadImage", () => {
  it("downloads images from Runware's hosts only", async () => {
    const fetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", fetch);
    expect(await downloadImage("https://im.runware.ai/image/a.jpg", {})).toMatchObject({ ok: true, value: { type: "image/jpeg" } });
    for (const url of ["http://im.runware.ai/a.jpg", "https://runware.ai.evil.example/a.jpg", "https://169.254.169.254/latest", "https://example.com/a.jpg"]) {
      expect((await downloadImage(url, {})).ok, url).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })));
    expect((await downloadImage("https://im.runware.ai/image/a.jpg", {})).ok).toBe(false);
  });
});

describe("free: whether Runware said the task did not run", () => {
  const free = async (response: () => Promise<Response>, taskType: "imageInference" | "getResponse") => {
    vi.stubGlobal("fetch", response);
    const result = await runTasks("k", [{ taskType }]);
    return !result.ok && result.error.free === true;
  };
  it("sending refused, or the task's own error; never a failed read of it", async () => {
    expect(await free(answer(401, {}), "imageInference")).toBe(true);
    expect(await free(answer(200, { errors: [{ code: "invalidSeed" }] }), "getResponse")).toBe(true);
    // Refused before it ran; after a server error or a time limit it may have run.
    for (const [status, no] of [[400, true], [429, true], [408, false], [502, false], [504, false]] as const) expect(await free(answer(status, {}), "imageInference"), String(status)).toBe(no);
    for (const status of [401, 429, 503]) expect(await free(answer(status, { errors: [{ code: "x" }] }), "getResponse")).toBe(false);
    expect(await free(() => Promise.reject(new TypeError("x")), "imageInference")).toBe(false);
  });
});
