import { afterEach, describe, expect, it, vi } from "vitest";
import { call, chatJson, keyInfo, openRouterUrl, parseSummary, parseTranscription, summaryBody, summaryInput, transcribe, transcriptionBody } from "./openrouter";

afterEach(() => vi.unstubAllGlobals());
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("openRouterUrl (test hook)", () => {
  it("uses OpenRouter's host unless the fake server is configured", () => {
    expect(openRouterUrl({})).toBe("https://openrouter.ai/api/v1");
    expect(openRouterUrl({ OPENROUTER_API_URL: "http://fake-ads:3002/openrouter/api/v1", ADS_TEST_HOST: "fake-ads" })).toBe("http://fake-ads:3002/openrouter/api/v1");
    expect(() => openRouterUrl({ OPENROUTER_API_URL: "https://evil.example/api/v1", ADS_TEST_HOST: "fake-ads" })).toThrow();
    expect(() => openRouterUrl({ OPENROUTER_API_URL: "https://evil.example/api/v1" })).toThrow();
  });
});

describe("a streamed chat", () => {
  const input = { model: "a/b", system: "rules", user: "brief", maxTokens: 100 };
  const streamed = (...lines: string[]) => vi.fn(async () => new Response(lines.map((line) => `${line}\n\n`).join(""), { headers: { "Content-Type": "text/event-stream" } }));
  const chunk = (content: string, more = {}) => `data: ${JSON.stringify({ choices: [{ delta: { content } }], ...more })}`;

  it("asks for the same privacy and price, hands the words over as they come, and knows the cost from the last chunk", async () => {
    const fetch = streamed(": OPENROUTER PROCESSING", chunk("{\"a\""), chunk(":1}"), chunk("", { usage: { cost: 0.004 } }), "data: [DONE]");
    vi.stubGlobal("fetch", fetch);
    const seen: string[] = [];
    expect(await chatJson("k", { ...input, maxPrice: { prompt: 5, completion: 25 } }, { onText: (text) => seen.push(text) })).toEqual({ ok: true, value: { text: '{"a":1}', cost: 0.004 } });
    expect(seen).toEqual(['{"a"', '{"a":1}']);
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({ stream: true, usage: { include: true }, provider: { zdr: true, max_price: { prompt: 5, completion: 25 } } });
  });

  it("is not whole when it stops halfway or ends with an error, and then says the cost only if it was told", async () => {
    const onText = () => {};
    vi.stubGlobal("fetch", streamed(chunk("{")));
    expect(await chatJson("k", input, { onText })).toEqual({ ok: false, error: { code: "openrouter_unavailable" } });
    vi.stubGlobal("fetch", streamed(chunk("{"), `data: ${JSON.stringify({ error: { code: 429 }, choices: [{ delta: { content: "" }, finish_reason: "error" }], usage: { cost: 0.001 } })}`));
    expect(await chatJson("k", input, { onText })).toEqual({ ok: false, error: { code: "rate_limited", cost: 0.001 } });
    vi.stubGlobal("fetch", async () => answer(402, {}));
    expect(await chatJson("k", input, { onText })).toMatchObject({ ok: false, error: { code: "openrouter_balance", free: true } });
  });
});

describe("call", () => {
  it("refuses paths outside the allow-list before sending", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(call("k", "/credits" as "/key")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the key as a bearer token and maps statuses to codes", async () => {
    const fetch = vi.fn(async () => answer(401, { error: { message: "No auth" } }));
    vi.stubGlobal("fetch", fetch);
    expect(await keyInfo("sk-or-secret")).toEqual({ ok: false, error: { code: "openrouter_key_refused", status: 401, free: true } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/key");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer sk-or-secret");
    for (const [status, code] of [[402, "openrouter_balance"], [429, "rate_limited"], [422, "openrouter_refused"], [503, "openrouter_unavailable"]] as const) {
      vi.stubGlobal("fetch", async () => answer(status, {}));
      expect(await call("k", "/key")).toMatchObject({ ok: false, error: { code } });
    }
  });

  it("is free only when the call was refused, not after a time limit or a server error", async () => {
    for (const [status, free] of [[400, true], [402, true], [429, true], [408, undefined], [502, undefined], [504, undefined]] as const) {
      vi.stubGlobal("fetch", async () => answer(status, {}));
      const result = await call("k", "/key");
      expect(!result.ok && result.error.free, String(status)).toBe(free);
    }
  });

  it("an answer without text says what it cost", async () => {
    const ask = { model: "a/b", system: "s", user: "u", maxTokens: 10 };
    vi.stubGlobal("fetch", async () => answer(200, { choices: [{ message: { content: null } }], usage: { cost: 0.02 } }));
    expect(await chatJson("k", ask)).toEqual({ ok: false, error: { code: "openrouter_invalid_response", cost: 0.02 } });
    vi.stubGlobal("fetch", async () => answer(200, { choices: [{ message: { content: "{}" } }], usage: { cost: -1 } }));
    expect(await chatJson("k", ask)).toEqual({ ok: true, value: { text: "{}", cost: null } });
  });

  it("reads the key's limit and usage", async () => {
    vi.stubGlobal("fetch", async () => answer(200, { data: { limit: null, usage: 1.5 } }));
    expect(await keyInfo("k")).toEqual({ ok: true, value: { limit: null, usage: 1.5 } });
  });
});

describe("speech-to-text", () => {
  it("asks for speakers, verbose answers and zero data retention, with inline Ogg audio", () => {
    expect(transcriptionBody("elevenlabs/scribe-v2", "AAAA", true)).toEqual({
      model: "elevenlabs/scribe-v2",
      input_audio: { data: "AAAA", format: "ogg" },
      response_format: "verbose_json",
      diarize: true,
      provider: { zdr: true },
    });
    expect(transcriptionBody("openai/whisper-1", "AAAA", false, "pl")).toEqual({ model: "openai/whisper-1", input_audio: { data: "AAAA", format: "ogg" }, language: "pl", provider: { zdr: true } });
  });

  it("asks once more without speakers when the model refuses them", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length % 2 ? answer(400, { error: { message: "diarize not supported" } }) : answer(200, { text: "Hello." });
    });
    expect(await transcribe("k", "openai/whisper-1", "AAAA", async () => true)).toEqual({ ok: true, value: { text: "Hello.", segments: null } });
    expect(bodies.map((b) => b.diarize ?? null)).toEqual([true, null]);
    // Not wanted any more: the audio does not leave a second time.
    expect(await transcribe("k", "openai/whisper-1", "AAAA", async () => false)).toMatchObject({ ok: false, error: { code: "openrouter_refused" } });
    expect(bodies).toHaveLength(3);
  });

  it("numbers speakers 1, 2, … from segments in order of appearance", () => {
    const parsed = parseTranscription({
      text: "a b c",
      segments: [
        { id: 0, start: 0, end: 1, text: " a ", speaker: 3 },
        { id: 1, start: 1, end: 2, text: "b", speaker: 0 },
        { id: 2, start: 2, end: 3, text: "c", speaker: 3 },
      ],
    });
    expect(parsed?.segments).toEqual([
      { speaker: 1, start: 0, end: 1, text: "a" },
      { speaker: 2, start: 1, end: 2, text: "b" },
      { speaker: 1, start: 2, end: 3, text: "c" },
    ]);
  });

  it("groups words by speaker when only words carry labels, and keeps plain segments without them", () => {
    const words = [
      { word: "Dzień", start: 0, end: 0.3, speaker_label: "speaker_0" },
      { word: "dobry", start: 0.3, end: 0.6, speaker_label: "speaker_0" },
      { word: ",", start: 0.6, end: 0.6, speaker_label: "speaker_0" },
      { word: "(laughs)", type: "audio_event", start: 0.6, end: 0.9 },
      { word: "Witam", start: 1, end: 1.4, speaker_label: "speaker_1" },
    ];
    expect(parseTranscription({ text: "Dzień dobry, Witam", words })?.segments).toEqual([
      { speaker: 1, start: 0, end: 0.6, text: "Dzień dobry," },
      { speaker: 2, start: 1, end: 1.4, text: "Witam" },
    ]);
    expect(parseTranscription({ text: "x", segments: [{ id: 0, start: 0, end: 1, text: "x" }] })?.segments).toEqual([{ speaker: null, start: 0, end: 1, text: "x" }]);
    expect(parseTranscription({ segments: [] })).toBeNull();
    // As Postgres can store it.
    expect(parseTranscription({ text: "a\0b\ud800", segments: [{ start: 0, end: 1, text: "a\0b" }] })).toEqual({ text: "ab", segments: [{ speaker: null, start: 0, end: 1, text: "ab" }] });
    expect(parseTranscription({ text: "x", words: [{ word: "a\0", start: 0, end: 1, speaker: 1 }] })?.segments?.[0].text).toBe("a");
  });
});

describe("summary", () => {
  it("sends the speaker-labelled transcript, capped, and asks for JSON in the team language", () => {
    const input = summaryInput("a b", [
      { speaker: 1, start: 0, end: 1, text: "a" },
      { speaker: 2, start: 1, end: 2, text: "b" },
    ]);
    expect(input).toBe("Speaker 1: a\nSpeaker 2: b");
    expect(summaryInput("x".repeat(70_000), null)).toHaveLength(60_000);
    const body = summaryBody("google/gemini-3.8-flash", input, "pl");
    expect(body).toMatchObject({ model: "google/gemini-3.8-flash", response_format: { type: "json_object" }, provider: { zdr: true } });
    expect(body.messages[0].content).toContain("in Polish");
    expect(body.messages[1]).toEqual({ role: "user", content: input });
  });

  it("parses the model's JSON (also inside a fence), caps it, and refuses anything else", () => {
    const reply = (content: string | null) => ({ choices: [{ message: { content } }] });
    const long = { summary: "s".repeat(2000), agreements: Array.from({ length: 12 }, (_, i) => `a${i}`), nextSteps: [" next ", ""] };
    expect(parseSummary(reply(`\`\`\`json\n${JSON.stringify(long)}\n\`\`\``))).toEqual({ summary: "s".repeat(1200), agreements: long.agreements.slice(0, 10), nextSteps: ["next"] });
    expect(parseSummary(reply(JSON.stringify({ summary: "ok" })))).toEqual({ summary: "ok", agreements: [], nextSteps: [] });
    expect(parseSummary(reply(JSON.stringify({ summary: "o\0k", nextSteps: ["a\0"] })))).toEqual({ summary: "ok", agreements: [], nextSteps: ["a"] });
    expect(parseSummary(reply("Sure! Here is the summary."))).toBeNull();
    expect(parseSummary(reply(JSON.stringify({ summary: "" })))).toBeNull();
    expect(parseSummary(reply(null))).toBeNull();
    expect(parseSummary({})).toBeNull();
  });
});
