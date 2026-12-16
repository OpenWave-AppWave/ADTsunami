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
    expect(await runTasks("secret-key", [{ taskType: "authentication" }])).toEqual({ ok: false, error: { code: "runware_key_refused", retryable: false } });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer secret-key");
    vi.stubGlobal("fetch", answer(400, { errors: [{ code: "rejectedContent", retryable: false }] }));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toMatchObject({ ok: false, error: { code: "runware_content_refused" } });
    vi.stubGlobal("fetch", answer(429, { errors: [{ code: "serviceOverloaded", retryable: true, retryAfter: 7 }] }));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toEqual({ ok: false, error: { code: "rate_limited", retryable: true, retryAfterMs: 7000 } });
    vi.stubGlobal("fetch", answer(402, {}));
    expect(await runTasks("k", [{ taskType: "imageInference" }])).toMatchObject({ ok: false, error: { code: "runware_balance" } });
  });
});

describe("tasks", () => {
  it("puts the system prompt in settings and returns the text and cost", async () => {
    const fetch = answer(200, { data: [{ taskType: "textInference", taskUUID: "t", text: "{}", cost: 0.012 }] });
    vi.stubGlobal("fetch", fetch);
    expect(await textInference("k", { model: "anthropic:claude@sonnet-4.6", system: "rules", user: "brief", maxTokens: 6000 })).toEqual({ ok: true, value: { text: "{}", cost: 0.012 } });
    const [task] = JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(task).toMatchObject({ taskType: "textInference", settings: { systemPrompt: "rules", maxTokens: 6000 }, messages: [{ role: "user", content: "brief" }] });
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
