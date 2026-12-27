import { describe, expect, it } from "vitest";
import { readEvents } from "./sse";

describe("a streamed answer", () => {
  it("lets go of one that never ends its line, long before the limit for the whole of it", async () => {
    let sent = 0;
    const piece = new TextEncoder().encode("x".repeat(64 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += piece.length;
        if (sent > 10 * 1024 * 1024) controller.close();
        else controller.enqueue(piece);
      },
    });
    expect(await readEvents(body, () => {})).toBe("cut");
    expect(sent).toBeLessThan(2 * 1024 * 1024);
  });

  it("reads a line that comes in many pieces, and several in one", async () => {
    const chunks = ["da", 'ta: {"a"', ':1}\ndata: {"a":2}\n', "data: [DONE]\n"].map((c) => new TextEncoder().encode(c));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
      },
    });
    const events: unknown[] = [];
    expect(await readEvents(body, (event) => events.push(event))).toBe("whole");
    expect(events).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it("ends where the format says so, without waiting for a connection that stays open", async () => {
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.enqueue(new TextEncoder().encode('data: {"a":1}\ndata: {"end":true}\ndata: {"a":2}\n')) });
    const events: unknown[] = [];
    expect(await readEvents(body, (event) => (events.push(event), (event as { end?: true }).end && "last"), { idleMs: 200 })).toBe("whole");
    expect(events).toHaveLength(2);
  });
});
