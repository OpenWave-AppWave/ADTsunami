import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApi, decodeCursor, defineRoute, encodeCursor, piiField, type Principal } from "./rest";

const lead = z.object({ id: z.string(), stage: z.enum(["new", "won"]), email: piiField(z.string().nullable()), tags: z.array(z.object({ label: z.string(), by: piiField(z.string()).optional() })), owner: z.object({ name: piiField(z.string()) }).nullable() });
const row = { id: "1", stage: "new" as const, email: "jan@x.example", tags: [{ label: "a", by: "Jan" }], owner: { name: "Anna" }, secret: "hidden" };
const seen: unknown[] = [];
const failures: string[] = [];
const routes = [
  defineRoute({ method: "GET", path: "/leads", scope: "read", summary: "List", query: z.object({ limit: z.coerce.number().int().max(100).default(50) }), response: z.object({ items: z.array(lead) }), run: async ({ query }) => (seen.push(query), { ok: true, value: { items: [row] } }) }),
  defineRoute({ method: "GET", path: "/leads/{id}", scope: "read", summary: "One", params: z.object({ id: z.uuid() }), response: lead, run: async () => ({ ok: false, status: 404, code: "not_found", message: "No such lead" }) }),
  defineRoute({ method: "POST", path: "/leads", scope: "write", summary: "Create", body: z.strictObject({ name: z.string() }), response: z.object({ id: z.string() }), run: async (c) => (seen.push(c), { ok: true, status: 201, value: { id: "2" } }) }),
  defineRoute({ method: "PATCH", path: "/leads/{id}", scope: "write", summary: "Broken", body: z.object({}), response: lead, run: async () => Promise.reject(new Error("jan@x.example")) }),
];
let limited = false;
const keys: Record<string, Principal> = Object.fromEntries([["r", ["read"]], ["p", ["read", "pii:read"]], ["w", ["read", "write"]], ["m", ["mcp", "write"]], ["mixed", ["read", "pii:read", "write", "mcp"]]].map(([id, scopes]) => [id as string, { id: id as string, name: "key", scopes: scopes as string[] }]));
const api = createApi({
  title: "Test",
  version: "1",
  baseUrl: "https://app.example",
  routes,
  authenticate: async (request) => keys[request.headers.get("authorization")?.slice(7) ?? ""] ?? null,
  limit: () => (limited ? { ok: false, retryAfterS: 12 } : { ok: true }),
  onError: (route) => failures.push(route),
});
const call = async (key: string | null, path: string, init: RequestInit = {}) => {
  const response = await api.handle(new Request(`https://app.example/api/v1${path}`, { ...init, headers: { ...(key && { authorization: `Bearer ${key}` }), ...init.headers } }));
  return { status: response.status, headers: response.headers, body: (await response.json()) as { error?: { code: string; message: string } } & Record<string, unknown> };
};
const post = (body: string, key: string | null = "k-1"): RequestInit => ({ method: "POST", body, ...(key && { headers: { "idempotency-key": key } }) });

describe("answers", () => {
  it("leave out personal fields without pii:read, undeclared ones always", async () => {
    const plain = await call("r", "/leads");
    expect(plain.body).toEqual({ items: [{ id: "1", stage: "new", tags: [{ label: "a" }], owner: {} }] });
    expect(plain.headers.get("cache-control")).toBe("no-store");
    expect((await call("p", "/leads")).body).toEqual({ items: [{ id: "1", stage: "new", email: "jan@x.example", tags: [{ label: "a", by: "Jan" }], owner: { name: "Anna" } }] });
  });

  it("refuse, when defined, a shape that could hide a personal field", () => {
    const define = (response: z.ZodType) => () => defineRoute({ method: "GET", path: "/x", scope: "read", summary: "x", response, run: async () => ({ ok: true, value: null }) });
    expect(define(z.object({ a: z.union([z.object({ b: piiField(z.string()) }), z.null()]) }))).toThrow("union");
    expect(define(z.record(z.string(), z.string()))).toThrow("record");
    expect(define(z.object({ a: z.string().default("x") }))).toThrow("default");
  });
});

describe("refusals", () => {
  it("come in the order key, limit, route, scope", async () => {
    const none = await call(null, "/nope");
    expect([none.status, none.headers.get("www-authenticate")]).toEqual([401, "Bearer"]);
    for (const assistant of ["m", "mixed"]) expect((await call(assistant, "/leads")).status).toBe(401);
    limited = true;
    const slow = await call("r", "/nope");
    limited = false;
    expect([slow.status, slow.headers.get("retry-after"), slow.body.error?.code]).toEqual([429, "12", "rate_limited"]);
    expect((await call("r", "/nope")).status).toBe(404);
    expect((await call("r", "/leads/1/x")).status).toBe(404);
    const method = await call("r", "/leads", { method: "DELETE" });
    expect([method.status, method.headers.get("allow")]).toEqual([405, "GET, POST"]);
    expect((await call("r", "/leads", post("not json"))).body.error?.code).toBe("missing_scope");
  });

  it("name the wrong field, never its value", async () => {
    const bad = await call("w", "/leads", post(JSON.stringify({ name: 5, "extra": "jan@x.example" })));
    expect(bad.status).toBe(400);
    expect(bad.body.error?.message).toBe("Check: name, extra");
    expect((await call("r", "/leads?limit=1000")).body.error).toEqual({ code: "invalid_query", message: "Check: limit" });
    expect((await call("r", "/leads?limits=5")).body.error?.code).toBe("invalid_query");
    expect((await call("r", "/leads?limit=5&limit=6")).body.error?.code).toBe("invalid_query");
    expect((await call("r", "/leads/not-a-uuid")).status).toBe(404);
    expect((await call("r", "/leads/%E0%A4%A")).status).toBe(404);
  });

  it("cover a missing Idempotency-Key and bad or large bodies", async () => {
    expect((await call("w", "/leads", post("{}", null))).body.error?.code).toBe("idempotency_key_required");
    expect((await call("w", "/leads", post("{"))).body.error?.code).toBe("invalid_body");
    expect((await call("w", "/leads", post(JSON.stringify({ name: "x".repeat(70_000) })))).status).toBe(413);
  });

  it("cover a key revoked while the body was on its way", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        delete keys.w;
        controller.enqueue(new TextEncoder().encode('{"name":"Jan"}'));
        controller.close();
      },
    }, { highWaterMark: 0 });
    const kept = keys.w;
    seen.length = 0;
    const late = await api.handle(new Request("https://app.example/api/v1/leads", { method: "POST", body, duplex: "half", headers: { authorization: "Bearer w", "idempotency-key": "k" } } as RequestInit));
    keys.w = kept;
    expect(late.status).toBe(401);
    expect(seen).toEqual([]);
  });

  it("stay in shape when the key cannot be checked", async () => {
    const down = createApi({ title: "T", version: "1", baseUrl: "https://app.example", routes, authenticate: async () => Promise.reject(new Error("database down")), limit: () => ({ ok: true }), onError: (route) => failures.push(route) });
    const response = await down.handle(new Request("https://app.example/api/v1/leads"));
    expect([response.status, await response.json()]).toEqual([500, { error: { code: "internal", message: "Something went wrong" } }]);
    expect(failures.pop()).toBe("request");
  });

  it("hide what went wrong inside", async () => {
    const broken = await call("w", "/leads/0b6f0c52-6a7e-4b43-9d0e-2f8f4b0f3a11", { method: "PATCH", body: "{}" });
    expect(broken.status).toBe(500);
    expect(JSON.stringify(broken.body)).not.toContain("jan@");
    expect(failures).toEqual(["PATCH /leads/{id}"]);
  });
});

it("a route gets parsed input and the idempotency key", async () => {
  seen.length = 0;
  await call("r", "/leads?limit=5");
  expect((await call("w", "/leads", post('{"name":"Jan"}'))).status).toBe(201);
  expect(seen).toEqual([{ limit: 5 }, expect.objectContaining({ body: { name: "Jan" }, idempotencyKey: "k-1", principal: keys.w })]);
});

it("the OpenAPI document is public and complete", async () => {
  const { status, body } = await call(null, "/openapi.json");
  expect(status).toBe(200);
  const paths = body.paths as Record<string, Record<string, { parameters: { name: string }[] }>>;
  expect(Object.entries(paths).flatMap(([path, methods]) => Object.keys(methods).map((m) => `${m} ${path}`))).toEqual(["get /leads", "post /leads", "get /leads/{id}", "patch /leads/{id}"]);
  expect(paths["/leads"].post.parameters.map((p) => p.name)).toEqual(["Idempotency-Key"]);
  expect(JSON.stringify(paths["/leads"].get)).toContain('"x-ocean-scope":"pii:read"');
});

it("a cursor comes back only in the shape it was made", () => {
  const schema = z.object({ at: z.iso.datetime(), id: z.string() });
  const value = { at: "2026-12-22T00:00:00Z", id: "1" };
  expect(decodeCursor(encodeCursor(value), schema)).toEqual(value);
  for (const bad of ["", "%%%", encodeCursor({ at: "x" }), "a".repeat(501)]) expect(decodeCursor(bad, schema)).toBeNull();
});
