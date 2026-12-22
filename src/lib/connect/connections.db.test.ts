import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Read once when the module loads: this test plays the other app on this machine.
vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.OCEAN_TEST_BASE_URL = "http://localhost:1";
});
const { accountEvent, appConnection, connectionCode, session } = await import("@/db/schema");
const { connect, createCode, disconnect, listConnections, testConnection } = await import("@/lib/connect/connections");
const { eventRoute, pairRoute } = await import("@/lib/connect/events");
const { db } = await import("@/lib/db");
const { createMember, deactivateMember, reactivateMember } = await import("@/lib/team");

const tag = randomBytes(4).toString("hex");
let memberId = "";
let adminId = "";
let sessionId = "";
const signIn = async () => {
  sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: memberId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
};
let server: Server;
let peerUrl = "";
/** What the other app answers, and what it was asked. */
let onRequest: (path: string, headers: Record<string, string>, body: string) => Promise<{ status: number; body: unknown }> | { status: number; body: unknown };
const asked: { path: string; body: { type?: string } }[] = [];

const secretOf = (bytes = randomBytes(32)) => `whsec_${bytes.toString("base64")}`;
// Signed here by hand, so that a mistake in the library cannot hide.
function signed(secret: string, connection: string, event: object, at = Math.floor(Date.now() / 1000)) {
  const id = (event as { id?: string }).id ?? randomUUID();
  const body = JSON.stringify(event);
  const mac = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${at}.${body}`).digest("base64");
  return new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": `v1,${mac}`, "ocean-connection": connection, "x-forwarded-for": tag }, body });
}
const event = (type: string, data: unknown = {}, extra: object = {}) => ({ id: randomUUID(), type, version: 1, occurredAt: new Date().toISOString(), origin: "hydrophone", actor: null, data, ...extra });
const send = async (request: Request) => {
  const response = await eventRoute(request);
  return { status: response.status, body: await response.json() };
};
const pair = async (body: object, ip = randomUUID()) => {
  const response = await pairRoute(new Request("http://localhost/api/v1/connections/pair", { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
};
const verified = { status: 200, body: { status: "applied", result: { app: "hydrophone", contractVersion: 1, baseUrl: "http://localhost:1" } } };
const request = (code: string, extra: object = {}) => ({ code, connectionId: randomUUID(), app: "hydrophone", baseUrl: peerUrl, secret: secretOf(), contractVersion: 1, ...extra });
const code = async () => {
  const made = await createCode(memberId, sessionId, "hydrophone", peerUrl);
  if (!made.ok) throw new Error(made.error);
  return made.code;
};
const rows = () => db.select().from(appConnection);

beforeAll(async () => {
  server = createServer((req, res) => {
    // Other programs on this machine try ports at random; the app only ever posts.
    if (req.method !== "POST") return void res.writeHead(404).end();
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      asked.push({ path: req.url ?? "", body: JSON.parse(body) });
      const answer = await onRequest(req.url ?? "", req.headers as Record<string, string>, body);
      res.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  peerUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  for (const role of ["member", "admin"]) {
    const made = await createMember(`conn.${role}.${tag}@example.com`, "Conn", `pass-${randomBytes(12).toString("hex")}`);
    if (!made.ok) throw new Error(made.error);
    if (role === "member") memberId = made.userId;
    else adminId = made.userId;
  }
  await signIn();
});
beforeEach(async () => {
  await db.execute(sql`delete from app_connection; delete from connection_code`);
  asked.length = 0;
  onRequest = () => verified;
});
afterAll(async () => {
  await db.execute(sql`delete from app_connection; delete from connection_code`);
  server.close();
  await db.$client.end();
});

describe("another app connecting with our code", () => {
  it("is asked back, then gets our secret; the code works once", async () => {
    const input = request(await code());
    onRequest = (_path, headers, body) => {
      const mac = createHmac("sha256", Buffer.from(input.secret.slice(6), "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
      expect([headers["webhook-signature"], headers["ocean-connection"]]).toEqual([`v1,${mac}`, input.connectionId]);
      return verified;
    };
    const answer = await pair(input);
    expect(answer).toEqual({ status: 200, body: { app: "adtsunami", secret: expect.stringMatching(/^whsec_/), contractVersion: 1 } });
    expect(asked).toMatchObject([{ path: "/api/v1/connections/events", body: { type: "connection.verify" } }]);
    const [row] = await rows();
    expect(row).toMatchObject({ id: input.connectionId, app: "hydrophone", baseUrl: peerUrl, state: "active", createdById: memberId });
    // Neither secret is stored in the clear, and the answer does not give theirs back.
    expect(JSON.stringify([row, answer])).not.toContain(input.secret.slice(6));
    expect(JSON.stringify(row)).not.toContain(answer.body.secret.slice(6));
    expect((await send(signed(answer.body.secret, input.connectionId, event("connection.verify")))).body).toEqual({ status: "applied", result: { app: "adtsunami", contractVersion: 1, baseUrl: peerUrl } });
    expect(await pair(request(input.code))).toEqual({ status: 403, body: { error: { code: "code_invalid", message: "code_invalid" } } });
    expect(await createCode(memberId, sessionId, "hydrophone", peerUrl)).toEqual({ ok: false, error: "already_connected" });
  });

  it("is refused with a wrong, old or other app's code, a bad address or no answer, and leaves nothing", async () => {
    const codeOf = async (input: object) => (await pair(input)).body.error.code;
    expect(await codeOf(request("ocp_guess"))).toBe("code_invalid");
    const old = await code();
    await db.update(connectionCode).set({ expiresAt: new Date(Date.now() - 1) });
    expect(await codeOf(request(old))).toBe("code_invalid");
    const first = await code();
    const second = await code();
    expect(await codeOf(request(first))).toBe("code_invalid");
    expect(await codeOf(request(second, { app: "mailocean" }))).toBe("wrong_app");
    for (const baseUrl of ["http://169.254.169.254", "http://10.0.0.1", "https://evil.example:8443", `${peerUrl}/path`, "ftp://localhost"]) expect([baseUrl, await codeOf(request(await code(), { baseUrl }))]).toEqual([baseUrl, "invalid_address"]);
    expect(await codeOf(request(await code(), { contractVersion: 2 }))).toBe("version_mismatch");
    expect(asked).toEqual([]);
    for (const answer of [{ status: 401, body: {} }, { status: 200, body: { status: "applied", result: { app: "mailocean", contractVersion: 1, baseUrl: "http://localhost:1" } } }, { status: 200, body: { status: "applied", result: { app: "hydrophone", contractVersion: 1 } } }]) {
      onRequest = () => answer;
      expect(await codeOf(request(await code()))).toBe("verify_failed");
    }
    expect(await rows()).toEqual([]);
  });

  it("is refused when a site in between passes the request on: no secret leaves, the code is spent", async () => {
    const input = request(await code());
    // The honest app answers with the address its member was given: not ours.
    onRequest = () => ({ status: 200, body: { status: "applied", result: { app: "hydrophone", contractVersion: 1, baseUrl: "https://adtsunami.evil.example" } } });
    const answer = await pair(input);
    expect(answer).toEqual({ status: 403, body: { error: { code: "wrong_address", message: "wrong_address" } } });
    expect(JSON.stringify(answer)).not.toContain("whsec_");
    onRequest = () => verified;
    expect((await pair(request(input.code))).body.error.code).toBe("code_invalid");
    expect(await rows()).toEqual([]);
  });

  it("works only for the address the member gave: another site with the code is not even asked back", async () => {
    const input = request(await code(), { baseUrl: "https://hydrophone.evil.example" });
    asked.length = 0;
    expect((await pair(input)).body).toEqual({ error: { code: "wrong_address", message: "wrong_address" } });
    expect(asked).toEqual([]);
    onRequest = () => verified;
    expect((await pair(request(input.code))).body.error.code).toBe("code_invalid");
    for (const address of ["http://hydrophone.example.com", "http://localhost:1", "", "https://crm.example.com/x"]) expect(await createCode(memberId, sessionId, "hydrophone", address)).toEqual({ ok: false, error: "invalid_address" });
  });

  it("cannot use a code of someone who has since left", async () => {
    const made = await code();
    expect(await deactivateMember(adminId, memberId)).toEqual({ ok: true });
    expect((await pair(request(made))).body.error.code).toBe("code_invalid");
    expect(await reactivateMember(adminId, memberId)).toEqual({ ok: true });
    await signIn();
  });

  it("cannot finish, from either side, when its member is locked out meanwhile", async () => {
    const lockOut = async () => {
      await deactivateMember(adminId, memberId);
      await reactivateMember(adminId, memberId);
    };
    const input = request(await code());
    onRequest = async () => (await lockOut(), verified);
    expect((await pair(input)).body.error.code).toBe("code_invalid");
    await signIn();
    const told: string[] = [];
    onRequest = async (path, _headers, body) => {
      if (path === "/api/v1/connections/pair") return (await lockOut(), { status: 200, body: { app: "hydrophone", secret: secretOf(), contractVersion: 1 } });
      told.push(JSON.parse(body).type);
      return { status: 200, body: { status: "applied", result: {} } };
    };
    expect(await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_x")).toEqual({ ok: false, error: "unauthorized" });
    // The other app thought we were connected.
    expect(told).toEqual(["connection.closed"]);
    expect(await createCode(memberId, sessionId, "hydrophone", peerUrl)).toEqual({ ok: false, error: "unauthorized" });
    expect(await rows()).toEqual([]);
    await signIn();
  });

  it("can be closed whatever case its id came in", async () => {
    const input = request(await code(), { connectionId: randomUUID().toUpperCase() });
    const { body } = await pair(input);
    expect(await testConnection(input.connectionId.toLowerCase())).toEqual({ ok: true });
    expect((await send(signed(body.secret, input.connectionId, event("connection.verify")))).status).toBe(200);
    expect(await disconnect(memberId, input.connectionId.toLowerCase())).toMatchObject({ ok: true });
  });

  it("is refused while we are pasting a code ourselves, so that both sides never hold different connections", async () => {
    const input = request(await code());
    let theirs: { body: { error?: { code: string } } } | undefined;
    onRequest = async (path) => {
      if (path !== "/api/v1/connections/pair") return verified;
      theirs = await pair(input);
      return { status: 409, body: { error: { code: "busy", message: "" } } };
    };
    expect(await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_x")).toEqual({ ok: false, error: "busy" });
    expect(theirs?.body.error?.code).toBe("busy");
    expect(await rows()).toEqual([]);
    // Two members at once: the second does not end the first one's pairing.
    let second: unknown;
    onRequest = async (path, _headers, body) => {
      if (path !== "/api/v1/connections/pair") return verified;
      second ??= await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_y");
      expect(JSON.parse(body).code).toBe("ocp_x");
      return { status: 200, body: { app: "hydrophone", secret: secretOf(), contractVersion: 1 } };
    };
    expect(await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_x")).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, error: "busy" });
  });

  it("tries codes only a few times a minute", async () => {
    const ip = randomUUID();
    for (let i = 0; i < 10; i++) expect((await pair(request("ocp_guess"), ip)).status).toBe(403);
    expect((await pair(request("ocp_guess"), ip)).status).toBe(429);
  });
});

describe("connecting with another app's code", () => {
  const theirs = secretOf();
  /** The other app: asks us back with the secret we sent, then answers with its own. */
  const accept = (extra: object = {}) => async (path: string, _headers: unknown, body: string) => {
    if (path !== "/api/v1/connections/pair") return { status: 200, body: { status: "applied", result: {} } };
    const input = JSON.parse(body);
    const back = await send(signed(input.secret, input.connectionId, event("connection.verify")));
    if (back.body.result?.app !== "adtsunami") return { status: 502, body: { error: { code: "verify_failed", message: "" } } };
    return { status: 200, body: { app: "hydrophone", secret: theirs, contractVersion: 1, ...extra } };
  };

  it("answers its question while waiting, then is connected both ways", async () => {
    onRequest = accept();
    expect(await connect(memberId, sessionId, "hydrophone", `${peerUrl}/`, " ocp_theirs ")).toEqual({ ok: true });
    expect(asked[0].body).toMatchObject({ code: "ocp_theirs", app: "adtsunami", baseUrl: "http://localhost:1", contractVersion: 1 });
    const [row] = await listConnections();
    expect(row).toMatchObject({ app: "hydrophone", baseUrl: peerUrl, connectedBy: "Conn", lastError: null });
    onRequest = (_path, headers, body) => {
      const mac = createHmac("sha256", Buffer.from(theirs.slice(6), "base64")).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
      return headers["webhook-signature"] === `v1,${mac}` ? verified : { status: 401, body: {} };
    };
    expect(await testConnection(row.id)).toEqual({ ok: true });
    onRequest = () => ({ status: 500, body: {} });
    expect(await testConnection(row.id)).toEqual({ ok: false, error: "http_500" });
    expect((await listConnections())[0].lastError).toBe("http_500");
    onRequest = () => ({ status: 400, body: { error: { code: "call_0048_600_100_200", message: "" } } });
    expect(await testConnection(row.id)).toEqual({ ok: false, error: "bad_reply" });
  });

  it("says why it failed and leaves nothing", async () => {
    const errorOf = async () => (await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_x") as { error: string }).error;
    onRequest = () => ({ status: 403, body: { error: { code: "code_invalid", message: "x" } } });
    expect(await errorOf()).toBe("code_invalid");
    onRequest = () => ({ status: 404, body: "<html>" });
    expect(await errorOf()).toBe("not_ocean");
    onRequest = accept({ app: "mailocean" });
    expect(await errorOf()).toBe("wrong_app");
    expect(await connect(memberId, sessionId, "hydrophone", "https://10.0.0.1", "ocp_x")).toEqual({ ok: false, error: "address_not_allowed" });
    for (const address of ["http://hydro.example", "hydro.example", "http://localhost:1"]) expect(await connect(memberId, sessionId, "hydrophone", address, "ocp_x")).toEqual({ ok: false, error: "invalid_address" });
    expect(await rows()).toEqual([]);
  });
});

it("tells the other app it is not connected whatever goes wrong after its answer", async () => {
  onRequest = async (path) => {
    if (path !== "/api/v1/connections/pair") return { status: 200, body: { status: "applied", result: {} } };
    await db.execute(sql`alter table app_connection add constraint broken check (state <> 'active') not valid`);
    return { status: 200, body: { app: "hydrophone", secret: secretOf(), contractVersion: 1 } };
  };
  asked.length = 0;
  try {
    await expect(connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_theirs")).rejects.toThrow();
  } finally {
    await db.execute(sql`alter table app_connection drop constraint if exists broken`);
  }
  expect(asked.map((a) => a.body.type)).toEqual([undefined, "connection.closed"]);
  expect(await rows()).toEqual([]);
});

describe("an event", () => {
  const paired = async () => {
    const input = request(await code());
    const { body } = await pair(input);
    return { id: input.connectionId, secret: body.secret as string };
  };

  it("needs a fresh signature of its own connection, its own id and its own app", async () => {
    const { id, secret } = await paired();
    const closed = event("connection.closed");
    expect((await send(signed(secretOf(), id, closed))).status).toBe(401);
    expect((await send(signed(secret, randomUUID(), closed))).status).toBe(401);
    expect((await send(signed(secret, id, closed, Math.floor(Date.now() / 1000) - 400))).status).toBe(401);
    expect((await send(signed(secret, id, event("connection.closed", {}, { origin: "mailocean" })))).status).toBe(400);
    const other = signed(secret, id, closed);
    expect((await send(new Request(other.url, { method: "POST", headers: other.headers, body: JSON.stringify({ ...closed, id: randomUUID() }) }))).status).toBe(401);
    expect((await send(signed(secret, id, event("something.new")))).body).toEqual({ status: "ignored", result: null });
    expect((await rows())[0].state).toBe("active");
  });

  it("connection.closed ends it here, forgets the secrets and frees the app", async () => {
    const { id, secret } = await paired();
    expect((await send(signed(secret, id, event("connection.closed")))).body).toEqual({ status: "applied", result: {} });
    expect((await rows())[0]).toMatchObject({ state: "closed", secretIn: null, secretOut: null });
    expect((await send(signed(secret, id, event("connection.verify")))).status).toBe(410);
    expect(await testConnection(id)).toEqual({ ok: false, error: "not_found" });
    expect((await createCode(memberId, sessionId, "hydrophone", peerUrl)).ok).toBe(true);
  });

  it("a pending connection answers nothing but the question", async () => {
    let answered: { status: number }[] = [];
    onRequest = async (_path, _headers, body) => {
      const input = JSON.parse(body);
      answered = [await send(signed(input.secret, input.connectionId, event("connection.closed"))), await send(signed(input.secret, input.connectionId, event("connection.verify")))];
      return { status: 500, body: {} };
    };
    await connect(memberId, sessionId, "hydrophone", peerUrl, "ocp_x");
    expect(answered.map((a) => a.status)).toEqual([401, 200]);
  });

  it("disconnecting here works at once and tells the other app, reachable or not", async () => {
    const first = await paired();
    onRequest = () => ({ status: 500, body: {} });
    expect(await disconnect(memberId, first.id)).toEqual({ ok: true, told: false });
    onRequest = (_path, _headers, body) => (JSON.parse(body).type === "connection.verify" ? verified : { status: 200, body: { status: "applied", result: {} } });
    const second = await paired();
    expect(await disconnect(memberId, second.id)).toEqual({ ok: true, told: true });
    expect(asked.at(-1)?.body.type).toBe("connection.closed");
    expect(await disconnect(memberId, second.id)).toEqual({ ok: false, error: "not_found" });
    const events = await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(inArray(accountEvent.type, ["app_connected", "app_disconnected"]));
    expect(events.filter((e) => e.detail?.includes(peerUrl)).length).toBeGreaterThanOrEqual(4);
    expect(await db.select().from(appConnection).where(eq(appConnection.state, "active"))).toEqual([]);
  });
});
