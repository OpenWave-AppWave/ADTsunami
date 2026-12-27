const DEFAULT_MAX = 20 * 1024 * 1024;
/** Far above any event: a longer line has no end, and nobody holds on to it. */
const MAX_LINE = 1024 * 1024;
const DEFAULT_IDLE_MS = 60_000;

/**
 * Reads a streamed answer (server-sent events, one JSON object per `data:` line, as Runware and OpenRouter send them)
 * and hands over each event. `whole` only when its closing `[DONE]` came, or `onEvent` answered `"last"` for a format that
 * ends another way: anything else was cut off (`cut`) or fell silent (`timeout`; the providers send a comment while the model thinks).
 */
export async function readEvents(body: ReadableStream<Uint8Array> | null, onEvent: (event: unknown) => unknown, { max = DEFAULT_MAX, idleMs = DEFAULT_IDLE_MS } = {}): Promise<"whole" | "cut" | "timeout"> {
  if (!body) return "cut";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  // The line that has not ended yet; each piece is searched once, however many a line comes in.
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
      const lines = decoder.decode(next.value, { stream: true }).split("\n");
      lines[0] = rest + lines[0];
      rest = lines.pop() ?? "";
      if (rest.length > MAX_LINE) return "cut";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return "whole";
        if (onEvent(JSON.parse(data)) === "last") return "whole";
      }
    }
  } catch (error) {
    return error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "cut";
  } finally {
    // Closes the connection: a provider that can stop then stops, and stops charging.
    await reader.cancel().catch(() => {});
  }
}
