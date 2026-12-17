import { describe, expect, it, vi } from "vitest";
import { beat, beating, HEARTBEAT_FILE, withTimeout } from "@/worker/job";

describe("withTimeout", () => {
  it("passes a timely result through and rejects one that hangs", async () => {
    await expect(withTimeout(Promise.resolve("up"), 50)).resolves.toBe("up");
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow("timed out after 20 ms");
  });
});

describe("beating", () => {
  it("beats before the run and hands it the job's signal", async () => {
    const order: string[] = [];
    const signal = new AbortController().signal;
    const handler = beating(
      async (got) => {
        expect(got).toBe(signal);
        order.push("run");
      },
      () => order.push("beat"),
    );
    await handler([{ signal }]);
    expect(order).toEqual(["beat", "run"]);
  });

  it("still beats when the run throws, and the job fails with the error", async () => {
    const onBeat = vi.fn();
    const controller = new AbortController();
    controller.abort(new Error("expired"));
    const handler = beating(async (signal) => signal.throwIfAborted(), onBeat);
    await expect(handler([{ signal: controller.signal }])).rejects.toThrow("expired");
    expect(onBeat).toHaveBeenCalledOnce();
  });
});

describe("beat", () => {
  it("writes the heartbeat file and swallows a failed write", async () => {
    const write = vi.fn(async () => {});
    await beat(write);
    expect(write).toHaveBeenCalledWith(HEARTBEAT_FILE, expect.any(String));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(beat(async () => Promise.reject(new Error("read-only")))).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith("worker heartbeat failed", "read-only");
    error.mockRestore();
  });
});
