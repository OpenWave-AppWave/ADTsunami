const DEFAULT_MAX = 20 * 1024 * 1024;
const DEFAULT_IDLE_MS = 60_000;

/**
 * Reads a streamed answer (server-sent events, one JSON object per `data:` line, as Runware and OpenRouter send them)
 * and hands over each event. `whole` only when its closing `[DONE]` came: anything else was cut off (`cut`) or fell
 * silent (`timeout`; the providers send a comment while the model thinks).
 */
export async function readEvents(body: ReadableStream<Uint8Array> | null, onEvent: (event: unknown) => void, { max = DEFAULT_MAX, idleMs = DEFAULT_IDLE_MS } = {}): Promise<"whole" | "cut" | "timeout"> {
  if (!body) return "cut";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let size = 0;
  try {
    for (;;) {
      const silence = Promise.withResolvers<null>();
      const timer = setTimeout(silence.resolve, idleMs, null);
      const next = await Promise.race([reader.read(), silence.promise]).finally(() => clearTimeout(timer));
      if (!next) return "timeout";
      if (next.done) return "cut";
      size += next.value.byteLength;
      if (size > max) return "cut";
      const lines = (rest + decoder.decode(next.value, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return "whole";
        onEvent(JSON.parse(data));
      }
    }
  } catch (error) {
    return error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "cut";
  } finally {
    // Closes the connection: a provider that can stop then stops, and stops charging.
    await reader.cancel().catch(() => {});
  }
}
