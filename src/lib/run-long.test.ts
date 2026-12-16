import { afterEach, describe, expect, it, vi } from "vitest";
import { runLong } from "./run-long";

afterEach(() => vi.unstubAllGlobals());

// Untyped view: the registry has no action with trailing optional arguments yet.
const run = runLong as (name: string, ...args: unknown[]) => Promise<unknown>;

describe("runLong", () => {
  it("leaves out trailing undefined arguments and turns failures into a reportable code", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      calls.push(String(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    await run("saveSmtp", "a", undefined, "text", undefined);
    expect(calls).toEqual(['["a",null,"text"]']);
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    expect(await runLong("sendSmtpTest")).toEqual({ ok: false, error: "http_500" });
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("offline");
    });
    expect(await runLong("sendSmtpTest")).toEqual({ ok: false, error: "network" });
  });
});
