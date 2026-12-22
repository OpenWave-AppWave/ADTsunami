import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type ClientDeps, fetchFilePart, parseBaseUrl, postEvent, postJson } from "./client";
import { FILE_PART_BYTES } from "./contract";
import { deliveryFrom, newSecret, verify } from "./signature";

let answer: (request: IncomingMessage, response: ServerResponse, body: Buffer) => void;
let hits = 0;
const server = createServer(async (request, response) => {
  hits += 1;
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  answer(request, response, Buffer.concat(chunks));
});
let base = "";
beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  hits = 0;
});

const refused = async () => {
  throw Object.assign(new Error("no"), { code: "address_not_allowed" });
};
const local: ClientDeps = { resolvePublicHost: refused, testHosts: ["localhost"] };

describe("parseBaseUrl", () => {
  it("accepts only a bare https origin", () => {
    expect([parseBaseUrl(" https://App.example/ "), parseBaseUrl("https://app.example:443")]).toEqual(["https://app.example", "https://app.example"]);
    for (const value of ["", "app.example", "http://app.example", "https://app.example:8443", "https://app.example/x", "https://app.example/?a", "https://u:p@app.example", "ftp://app.example", "http://localhost:3000"]) expect(parseBaseUrl(value)).toBeNull();
  });

  it("lets only the exact test host be http with a port", () => {
    expect(parseBaseUrl("http://localhost:3000", ["localhost"])).toBe("http://localhost:3000");
    expect(parseBaseUrl("http://localhost.evil.example:3000", ["localhost"])).toBeNull();
    expect(parseBaseUrl("ftp://localhost", ["localhost"])).toBeNull();
  });
});

describe("postJson", () => {
  it("refuses a private address before connecting", async () => {
    expect(await postJson({ resolvePublicHost: refused }, "https://internal.example", "/x", "{}")).toEqual({ ok: false, error: "address_not_allowed" });
    expect(await postJson({ resolvePublicHost: async () => Promise.reject(new Error("ENOTFOUND")) }, "https://none.example", "/x", "{}")).toEqual({ ok: false, error: "host_not_found" });
    expect(await postJson({ resolvePublicHost: refused }, base, "/x", "{}")).toEqual({ ok: false, error: "invalid_address" });
    expect(hits).toBe(0);
  });

  it("connects to the vetted address and checks TLS", async () => {
    // Port 443 of the loopback answers with nothing or no valid certificate for the name: never with success.
    const result = await postJson({ resolvePublicHost: async () => "127.0.0.1" }, "https://app.example", "/x", "{}", { timeoutMs: 2000 });
    expect(result).toMatchObject({ ok: false });
  });

  it("returns status, JSON and Retry-After; other content is null", async () => {
    answer = (_q, r, body) => r.writeHead(429, { "retry-after": "7" }).end(body);
    expect(await postJson(local, base, "/x", '{"ą":1}')).toEqual({ ok: true, status: 429, body: { ą: 1 }, retryAfterS: 7 });
    answer = (_q, r) => r.writeHead(502).end("<html>");
    expect(await postJson(local, base, "/x", "{}")).toEqual({ ok: true, status: 502, body: null, retryAfterS: null });
  });

  it("does not follow redirects", async () => {
    answer = (_q, r) => r.writeHead(307, { location: "/elsewhere" }).end();
    expect(await postJson(local, base, "/x", "{}")).toEqual({ ok: false, error: "redirected" });
    expect(hits).toBe(1);
  });

  // Node tells of an upgrade nobody asked for with `close` alone: no answer, no error, no time limit.
  it("ends at once when the other side switches protocols", async () => {
    answer = (q) => void q.socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n");
    expect(await Promise.race([postJson(local, base, "/x", "{}", { timeoutMs: 300 }), new Promise((done) => setTimeout(done, 1000, "still waiting"))])).toEqual({ ok: false, error: "connection_failed" });
  });

  it("stops at the size limit, the time limit and a cut connection", async () => {
    answer = (_q, r) => void r.end("x".repeat(100));
    expect(await postJson(local, base, "/x", "{}", { maxBytes: 99 })).toEqual({ ok: false, error: "too_large" });
    answer = () => undefined;
    expect(await postJson(local, base, "/x", "{}", { timeoutMs: 50 })).toEqual({ ok: false, error: "timeout" });
    answer = (_q, r) => void r.write("x", () => setTimeout(() => r.write("y"), 30));
    expect(await postJson(local, base, "/x", "{}", { timeoutMs: 100 })).toEqual({ ok: false, error: "timeout" });
    // A name server that never answers counts too.
    expect(await postJson({ resolvePublicHost: () => new Promise(() => {}) }, "https://app.example", "/x", "{}", { timeoutMs: 100 })).toEqual({ ok: false, error: "timeout" });
    answer = (q) => void q.socket.destroy();
    expect(await postJson(local, base, "/x", "{}")).toEqual({ ok: false, error: "connection_failed" });
  });
});

describe("over a connection", () => {
  const peer = () => ({ id: "0b6f0c52-6a7e-4b43-9d0e-2f8f4b0f3a11", baseUrl: base, secret });
  const secret = newSecret();
  const signedBy = (request: IncomingMessage, body: Buffer) => verify(deliveryFrom(new Headers(request.headers as Record<string, string>), body), secret);

  it("sends an event signed, with the connection's id", async () => {
    answer = (q, r, body) => r.end(JSON.stringify({ url: q.url, id: q.headers["webhook-id"], connection: q.headers["ocean-connection"], signed: signedBy(q, body) }));
    expect(await postEvent(local, peer(), "event-1", '{"a":"ż"}')).toMatchObject({ body: { url: "/api/v1/connections/events", id: "event-1", connection: peer().id, signed: true } });
  });

  it("streams a file part into the sink", async () => {
    const file = Buffer.alloc(3_000_000, "abc");
    answer = (q, r, body) => (signedBy(q, body) && q.url === "/api/v1/connections/files" ? r.end(file.subarray((JSON.parse(body.toString()) as { offset: number }).offset)) : r.writeHead(401).end());
    const got: Buffer[] = [];
    expect(await fetchFilePart(local, peer(), { recordingId: "r", file: "recording", offset: 1000 }, (chunk) => got.push(chunk))).toEqual({ ok: true, size: 2_999_000 });
    expect(got.length).toBeGreaterThan(1);
    expect(Buffer.concat(got).equals(file.subarray(1000))).toBe(true);
  });

  it("keeps refusals out of the file and ends on a full disk or too many bytes", async () => {
    const got: Buffer[] = [];
    const request = { recordingId: "r", file: "recording", offset: 0 } as const;
    answer = (_q, r) => r.writeHead(404).end('{"error":{"code":"not_found","message":"x"}}');
    expect(await fetchFilePart(local, peer(), request, (chunk) => got.push(chunk))).toEqual({ ok: false, error: "refused", code: "not_found" });
    expect(got).toEqual([]);
    answer = (_q, r) => r.end("data");
    expect(await fetchFilePart(local, peer(), request, () => Promise.reject(new Error("ENOSPC")))).toEqual({ ok: false, error: "connection_failed", code: null });
    answer = (_q, r) => r.end(Buffer.alloc(FILE_PART_BYTES + 1));
    let size = 0;
    expect(await fetchFilePart(local, peer(), request, (chunk) => (size += chunk.length))).toEqual({ ok: false, error: "too_large", code: null });
    expect(size).toBeLessThanOrEqual(FILE_PART_BYTES);
  });
});
