import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createMcp, defineTool, type McpOptions } from "./mcp";
import { newToken, pii, type PiiStore, safe, text } from "./pii";
import type { Principal } from "./rest";

const byHmac = new Map<string, string>();
const values = new Map<string, string>();
const store: PiiStore = {
  issue: async (list) => {
    for (const v of list) {
      if (byHmac.has(v.hmac)) continue;
      const token = newToken(v.kind);
      byHmac.set(v.hmac, token);
      values.set(token, v.value);
    }
    return new Map(list.map((v) => [v.hmac, byHmac.get(v.hmac)!]));
  },
  reveal: async (tokens) => new Map(tokens.flatMap((t) => (values.has(t) ? [[t, values.get(t)!]] : []))),
};
const anna = { id: "lead-1", name: "Anna Kowalska", email: "anna@klient.example", phone: "+48 600 100 200" };
const SECRETS = [anna.name, "Kowalsk", anna.email, "600 100 200", "600100200"];

const seen: unknown[] = [];
const failures: string[] = [];
const tools = [
  defineTool({
    name: "get_lead",
    title: "One lead",
    description: "A lead by its email",
    kind: "read",
    input: z.object({ email: z.email().optional() }),
    run: async ({ input }) => {
      seen.push(input);
      if (input.email && input.email !== anna.email) return { ok: false, code: "not_found" };
      return { ok: true, value: { id: safe(anna.id), name: pii("OSOBA", anna.name, anna.id), email: pii("EMAIL", anna.email, anna.id), note: text("Dzwoniłem do Kowalskiej: 600100200", anna), forgotten: `napisz na ${anna.email}` } };
    },
  }),
  defineTool({ name: "propose_note", title: "Propose a note", description: "Creates a proposal", kind: "propose", input: z.object({ text: z.string() }), run: async ({ input, principal }) => (seen.push([principal.id, input]), { ok: true, value: { proposalId: safe("p-1"), status: safe("pending") } }) }),
  defineTool({ name: "broken", title: "Broken", description: "Fails", kind: "read", input: z.object({}), run: async () => Promise.reject(new Error(`query failed: ${anna.email}`)) }),
  defineTool({ name: "huge", title: "Huge", description: "Too much", kind: "read", input: z.object({}), run: async () => ({ ok: true, value: Array.from({ length: 30 }, () => "x ".repeat(5000)) }) }),
];
const keys: Record<string, Principal> = {
  read: { id: "read", name: "Claude", scopes: ["read", "mcp"] },
  write: { id: "write", name: "Claude", scopes: ["read", "write", "mcp"] },
  rest: { id: "rest", name: "Zapier", scopes: ["read", "write", "pii:read"] },
};
let limited = false;
const make = (extra: Partial<McpOptions> = {}) =>
  createMcp({ name: "Test", version: "1", origin: "https://app.example", tools, authenticate: async (request) => keys[request.headers.get("authorization")?.slice(7) ?? ""] ?? null, limit: () => (limited ? { ok: false, retryAfterS: 9 } : { ok: true }), pii: { store, hmacKey: Buffer.alloc(32, 7) }, onError: (tool) => failures.push(tool), ...extra });
const mcp = make();

type Answer = { status: number; headers: Headers; raw: string; body: { result?: Record<string, unknown>; error?: { code: number; message: string } } };
async function send(key: string | null, body: unknown, headers: Record<string, string> = {}, server = mcp, method = "POST"): Promise<Answer> {
  const request = new Request("https://app.example/api/mcp", { method, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(key && { authorization: `Bearer ${key}` }), ...headers }, ...(method === "POST" && { body: typeof body === "string" ? body : JSON.stringify(body) }) });
  const response = await server.handle(request);
  const raw = await response.text();
  // The 2025 transport answers as one server-sent event.
  const json = /^data: (.*)$/m.exec(raw)?.[1] ?? raw;
  return { status: response.status, headers: response.headers, raw, body: json ? JSON.parse(json) : {} };
}

const MODERN = "2026-07-28";
const eras = {
  "2026-07-28": (key: string | null, method: string, params: Record<string, unknown> = {}, server = mcp) =>
    send(
      key,
      { jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" } } } },
      { "mcp-protocol-version": MODERN, "mcp-method": method, ...(typeof params.name === "string" && { "mcp-name": params.name }) },
      server,
    ),
  "2025-11-25": (key: string | null, method: string, params: Record<string, unknown> = {}, server = mcp) => send(key, { jsonrpc: "2.0", id: 1, method, params }, { "mcp-protocol-version": "2025-11-25" }, server),
};
const textOf = (answer: Answer) => JSON.parse((answer.body.result!.content as { text: string }[])[0].text);

beforeEach(() => {
  seen.length = 0;
  failures.length = 0;
});

describe.each(Object.entries(eras))("protocol %s", (_era, ask) => {
  it("lists the tools the key may use", async () => {
    const names = async (key: string) => ((await ask(key, "tools/list")).body.result!.tools as { name: string }[]).map((t) => t.name);
    expect(await names("read")).toEqual(["get_lead", "broken", "huge"]);
    expect(await names("write")).toEqual(["get_lead", "propose_note", "broken", "huge"]);
  });

  it("answers with tokens only, and takes them back as arguments", async () => {
    const first = await ask("read", "tools/call", { name: "get_lead", arguments: {} });
    expect(first.headers.get("cache-control")).toBe("no-store");
    for (const secret of SECRETS) expect(first.raw).not.toContain(secret);
    const lead = textOf(first);
    expect(lead).toMatchObject({ id: "lead-1", name: expect.stringMatching(/^\[OSOBA_/), forgotten: `napisz na ${lead.email}` });
    const second = await ask("read", "tools/call", { name: "get_lead", arguments: { email: lead.email } });
    expect(seen.at(-1)).toEqual({ email: anna.email });
    expect(textOf(second)).toEqual(lead);
    for (const secret of SECRETS) expect(second.raw).not.toContain(secret);
  });

  it("refuses without giving anything away", async () => {
    const call = async (key: string, name: string, args: object) => {
      const answer = await ask(key, "tools/call", { name, arguments: args });
      expect(answer.body.result?.isError).toBe(true);
      for (const secret of SECRETS) expect(answer.raw).not.toContain(secret);
      return textOf(answer).error;
    };
    const token = textOf(await ask("read", "tools/call", { name: "get_lead", arguments: {} })).name;
    expect(await call("read", "get_lead", { email: token })).toEqual({ code: "invalid_input", fields: ["email"] });
    expect(await call("read", "get_lead", { [anna.name]: 1 })).toEqual({ code: "invalid_input", fields: [] });
    expect(await call("read", "get_lead", { email: "[EMAIL_000000]" })).toEqual({ code: "unknown_token" });
    expect(await call("read", "get_lead", { email: "other@klient.example" })).toEqual({ code: "not_found" });
    expect(await call("read", "propose_note", { text: "x" })).toEqual({ code: "unknown_tool" });
    expect(await call("read", "nothing", {})).toEqual({ code: "unknown_tool" });
    expect(await call("read", "broken", {})).toEqual({ code: "internal" });
    expect(await call("read", "huge", {})).toEqual({ code: "result_too_large" });
    expect(failures).toEqual(["broken"]);
  });

  it("passes a proposal on with the values put back", async () => {
    const { email } = textOf(await ask("write", "tools/call", { name: "get_lead", arguments: {} }));
    expect(textOf(await ask("write", "tools/call", { name: "propose_note", arguments: { text: `Napisać do ${email}` } }))).toEqual({ proposalId: "p-1", status: "pending" });
    expect(seen.at(-1)).toEqual(["write", { text: `Napisać do ${anna.email}` }]);
  });
});

describe("the handshake", () => {
  it("tells a 2025 client the rules about tokens", async () => {
    const { body } = await eras["2025-11-25"]("read", "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(body.result).toMatchObject({ protocolVersion: "2025-11-25", serverInfo: { name: "Test" }, instructions: expect.stringContaining("tokens") });
  });

  it("lets a 2026 client discover the server", async () => {
    const { body } = await eras[MODERN]("read", "server/discover");
    expect(JSON.stringify(body.result)).toContain(MODERN);
  });

  it("refuses 2025 clients when told to", async () => {
    const strict = make({ legacy: "reject" });
    expect((await eras["2025-11-25"]("read", "tools/list", {}, strict)).body.error).toBeDefined();
    expect((await eras[MODERN]("read", "tools/list", {}, strict)).body.result).toBeDefined();
  });
});

describe("the door", () => {
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

  it("needs a working key with the scope mcp", async () => {
    const none = await send(null, list);
    expect([none.status, none.headers.get("www-authenticate")]).toEqual([401, "Bearer"]);
    expect((await send("wrong", list)).status).toBe(401);
    expect((await send("rest", list)).status).toBe(403);
    limited = true;
    const slow = await send("read", list);
    limited = false;
    expect([slow.status, slow.headers.get("retry-after")]).toEqual([429, "9"]);
  });

  it("refuses pages of other origins, other methods, batches and large or broken bodies", async () => {
    expect((await send("read", list, { origin: "https://evil.example" })).status).toBe(403);
    expect((await send("read", list, { origin: "null" })).status).toBe(403);
    expect((await send("read", list, { origin: "https://app.example" })).status).toBe(200);
    for (const method of ["GET", "DELETE"]) expect((await send("read", null, {}, mcp, method)).status).toBe(405);
    expect((await send("read", [list, list])).status).toBe(400);
    expect((await send("read", "{")).status).toBe(400);
    expect((await send("read", { ...list, params: { x: "x".repeat(300_000) } })).status).toBe(413);
    expect((await send("read", list, { "content-type": "text/plain" })).status).toBe(415);
  });

  it("opens no stream a client could hold", async () => {
    const answer = await eras[MODERN]("read", "subscriptions/listen", { notifications: { toolsListChanged: true } });
    expect(answer.body.error).toBeDefined();
  });

  it("refuses two tools of one name", () => {
    expect(() => make({ tools: [tools[0], tools[0]] })).toThrow("unique");
  });
});
