import { createServer, type Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { MAX_FORM_BYTES, MAX_PARAMETERS } from "./limit-requests.cjs";

let server: Server;
let base = "";
const seen: (string | undefined)[] = [];
beforeAll(async () => {
  server = createServer(async (request, response) => {
    seen.push(request.url);
    let size = 0;
    try {
      for await (const chunk of request) size += chunk.length;
    } catch {
      return;
    }
    response.end(String(size));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => void (seen.length = 0));
afterAll(() => server.close());

const query = (n: number, name = (i: number) => `k${i}`) => Array.from({ length: n }, (_, i) => `${name(i)}=1`).join("&");

it("answers an address with too many parameters itself, on any path and with repeated or empty names too", async () => {
  for (const path of [`/?${query(MAX_PARAMETERS + 1)}`, `/api/x?${query(MAX_PARAMETERS + 1, () => "a")}`, `/a/b?${"&".repeat(MAX_PARAMETERS)}`]) {
    const answer = await fetch(base + path);
    expect([answer.status, await answer.text()]).toEqual([414, "Too many parameters"]);
  }
  expect(seen).toEqual([]);
});

it("passes every other request on unchanged", async () => {
  const paths = ["/", `/contacts?${query(MAX_PARAMETERS)}`, `/sign-in?next=${encodeURIComponent(`/contacts?${query(500)}`)}`];
  for (const path of paths) expect((await fetch(base + path, { method: "POST", body: "a&".repeat(1000) })).status).toBe(200);
  expect(seen).toEqual(paths);
});

const form = { "Content-Type": "Application/X-WWW-Form-Urlencoded; charset=utf-8" };
const inPieces = (pieces: number) => new ReadableStream({ start: (c) => { for (let i = 0; i < pieces; i++) c.enqueue(new Uint8Array(1024).fill(97)); c.close(); } });
const send = (headers: Record<string, string>, body: BodyInit) => fetch(`${base}/api/x`, { method: "POST", headers, body, duplex: "half" } as RequestInit);

it("takes a usual form, and refuses a larger one whether or not it says so", async () => {
  expect(await (await send(form, "a".repeat(MAX_FORM_BYTES))).text()).toBe(String(MAX_FORM_BYTES));
  expect(await (await send(form, inPieces(16))).text()).toBe(String(MAX_FORM_BYTES));
  expect((await send(form, "a".repeat(MAX_FORM_BYTES + 1))).status).toBe(413);
  await expect(send(form, inPieces(17)).then((r) => r.text())).rejects.toThrow();
});

it("leaves every other body alone", async () => {
  for (const type of ["application/json", "multipart/form-data; boundary=x", "text/plain"]) {
    expect(await (await send({ "Content-Type": type }, "a".repeat(200_000))).text()).toBe("200000");
    expect(await (await send({ "Content-Type": type }, inPieces(200))).text()).toBe("204800");
  }
});

/** What a bare socket gets back until the server closes it. */
const raw = (head: string) =>
  new Promise<string>((done, fail) => {
    let answer = "";
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1", () => socket.write(`${head}\r\nHost: x\r\n\r\n`));
    socket.setTimeout(2000, () => socket.destroy(new Error("still open")));
    socket.on("data", (chunk) => (answer += chunk)).on("close", () => done(answer)).on("error", fail);
  });
const upgrade = "Connection: Upgrade\r\nUpgrade: websocket";

it("holds for upgrades and tunnels too, and lets usual ones through", async () => {
  for (const event of ["upgrade", "connect"]) server.on(event, (request, socket) => (seen.push(`${event} ${request.url}`), socket.end("HTTP/1.1 101 Switching Protocols\r\n\r\n")));
  const long = "a&".repeat(MAX_PARAMETERS);
  expect(await raw(`GET /x?${long} HTTP/1.1\r\n${upgrade}`)).toMatch(/^HTTP\/1\.1 414 /);
  expect(await raw(`CONNECT x:1?${long} HTTP/1.1`)).toMatch(/^HTTP\/1\.1 414 /);
  expect(seen).toEqual([]);
  expect(await raw(`GET /x?a=1&b=2 HTTP/1.1\r\n${upgrade}`)).toMatch(/ 101 /);
  expect(await raw("CONNECT x:1 HTTP/1.1")).toMatch(/ 101 /);
  expect(seen).toEqual(["upgrade /x?a=1&b=2", "connect x:1"]);
  server.removeAllListeners("upgrade").removeAllListeners("connect");
});
