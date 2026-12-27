import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, apiKey, lead, oauthAccessToken, oauthConsent, oauthGrant, oauthRefreshToken, oceanProposal, session, user } from "@/db/schema";
import { auth } from "@/lib/auth";
import { createKey } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { approveProposal, propose } from "@/lib/connect/proposals";
import { db } from "@/lib/db";
import { eraseLead } from "@/lib/leads";
import { authRoute, OAUTH_ROUTES, SIGN_IN_ROUTES, wellKnown } from "@/lib/oauth";
import { authenticateGrant, cleanUpOauth, mcpResource, origin, questionOver, revokeGrant } from "@/lib/oauth-grants";
import { changeOwnPassword, createMember, deactivateMember, reactivateMember, requestPasswordReset, resetPassword, setTemporaryPassword } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

// The library is real; only the clients' documents are answered here, as claude.ai served them on 2026-12-23.
const CODE = "https://claude.ai/oauth/claude-code-client-metadata";
const WEB = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const LOOPBACK = "http://localhost:53187/callback";
const WEB_BACK = "https://claude.ai/api/mcp/auth_callback";
const DOCUMENTS: Record<string, object> = {
  [CODE]: { client_id: CODE, client_name: "Claude Code", client_uri: "https://claude.ai", redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], application_type: "native", token_endpoint_auth_method: "none" },
  [WEB]: { client_id: WEB, client_name: "Claude", client_uri: "https://claude.ai", redirect_uris: [WEB_BACK], grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"], response_types: ["code"], token_endpoint_auth_method: "none" },
};
vi.mock("@better-auth/cimd/node", () => ({ fetchClientMetadataResource: async (input: string | URL | Request) => Response.json(DOCUMENTS[String(input instanceof Request ? input.url : input)]) }));

const tag = randomBytes(4).toString("hex");
const email = `oauth.${tag}@example.com`;
let password = `pass-${randomBytes(12).toString("hex")}`;
let memberId = "";
let adminId = "";
let cookie = "";

const route = authRoute(auth.handler, [...SIGN_IN_ROUTES, ...OAUTH_ROUTES]);
const base = `${origin()}/api/auth`;
const verifier = "v".repeat(50);
const sha = (value: string) => createHash("sha256").update(value).digest("base64url");
type Tokens = { status: number; error?: string; scope?: string; access_token: string; refresh_token: string };

const post = async (path: string, body: object | URLSearchParams, headers: Record<string, string> = {}) => {
  const form = body instanceof URLSearchParams;
  const response = await route(new Request(base + path, { method: "POST", headers: { "content-type": form ? "application/x-www-form-urlencoded" : "application/json", ...(form ? {} : { origin: origin() }), ...headers }, body: form ? body : JSON.stringify(body) }));
  return { response, json: await response.json().catch(() => null) };
};
const authorize = async (scope: string, client = CODE, back = LOOPBACK, extra: Record<string, string> = {}) => {
  const query = new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: back, scope, state: "s", code_challenge: sha(verifier), code_challenge_method: "S256", resource: mcpResource(), ...extra });
  const response = await route(new Request(`${base}/oauth2/authorize?${query}`, { headers: { cookie } }));
  return new URL(response.headers.get("location") ?? "", origin());
};
const signIn = async (query?: string) => {
  const { response, json } = await post("/sign-in/email", { email, password, ...(query ? { oauth_query: query } : {}) });
  cookie = response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return json;
};
/** The client asks for `asked`, the member allows `allowed`; the answer is where the browser goes next. */
const consent = async (asked: string, allowed: string, client = CODE, back = LOOPBACK) => {
  const page = await authorize(asked, client, back);
  expect(page.pathname).toBe("/oauth/consent");
  return (await post("/oauth2/consent", { accept: true, scope: allowed, oauth_query: page.search.slice(1) }, { cookie })).json;
};
const token = async (body: Record<string, string>, headers: Record<string, string> = {}): Promise<Tokens> => {
  const { response, json } = await post("/oauth2/token", new URLSearchParams({ resource: mcpResource(), ...body }), headers);
  return { status: response.status, ...json };
};
const redeem = (code: string, client = CODE, back = LOOPBACK) => token({ grant_type: "authorization_code", client_id: client, redirect_uri: back, code, code_verifier: verifier });
const connect = async (asked = "mcp write offline_access", allowed = asked, client = CODE, back = LOOPBACK) => redeem(new URL((await consent(asked, allowed, client, back)).url).searchParams.get("code") as string, client, back);
const refresh = (t: Tokens, client = CODE, extra = {}) => token({ grant_type: "refresh_token", client_id: client, refresh_token: t.refresh_token, ...extra });
const who = (t: Tokens) => authenticateGrant(new Request(mcpResource(), { headers: { authorization: `Bearer ${t.access_token}` } }));
const rpc = async (t: Tokens, method: string, params: object = {}) => {
  const response = await mcp.handle(new Request(mcpResource(), { method: "POST", headers: { authorization: `Bearer ${t.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }));
  const raw = await response.text();
  return { status: response.status, json: JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw) };
};
const tools = async (t: Tokens) => (await rpc(t, "tools/list")).json.result.tools.map((x: { name: string }) => x.name) as string[];
const windowOver = (t: Tokens) => db.update(oauthRefreshToken).set({ rotationReplayExpiresAt: new Date(Date.now() - 1000), rotatedAt: new Date(Date.now() - 90_000) }).where(eq(oauthRefreshToken.token, sha(t.refresh_token)));

beforeAll(async () => {
  for (const [name, address] of [["Olga", email], ["Admin", `oauth.admin.${tag}@example.com`]]) {
    const made = await createMember(address, name, password);
    if (!made.ok) throw new Error(made.error);
    if (name === "Olga") memberId = made.userId;
    else adminId = made.userId;
  }
});
beforeEach(async () => {
  await db.execute(sql`delete from oauth_grant; delete from oauth_access_token; delete from oauth_refresh_token`);
  await signIn();
});

describe("what a member allows", () => {
  it("signs in and comes back to the question", async () => {
    cookie = "";
    const page = await authorize("mcp offline_access");
    expect(page.pathname).toBe("/sign-in");
    expect(new URL((await signIn(page.search.slice(1))).url, origin()).pathname).toBe("/oauth/consent");
  });

  it("without writing: the token only reads, and the list has no tool that proposes", async () => {
    const t = await connect("mcp write offline_access", "mcp offline_access");
    expect(t.scope?.split(" ").sort()).toEqual(["mcp", "offline_access"]);
    expect(await who(t)).toMatchObject({ name: "Claude Code", scopes: ["mcp"], signedIn: true });
    const names = await tools(t);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => /^(propose|update|add|set|create)/.test(n))).toEqual([]);
    // Asking for more later is answered with less, not more.
    const wider = await refresh(t, CODE, { scope: "mcp write offline_access" });
    expect(wider.status).toBe(400);
    expect((await who(await refresh(t)))?.scopes).toEqual(["mcp"]);
  });

  it("with writing: both, and a proposal lives as long as the sign-in", async () => {
    const t = await connect();
    expect((await who(t))?.scopes.toSorted()).toEqual(["mcp", "write"]);
    expect((await tools(t)).some((n) => /^(propose|update|add|set|create)/.test(n))).toBe(true);
    const [row] = await db.insert(lead).values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date(), source: "native", adAccountId: "1234567890", fullName: "Łucja Wrońska", answers: [] }).returning();
    const [grant] = await db.select().from(oauthGrant).orderBy(oauthGrant.createdAt).limit(1);
    const principal = await who(t);
    if (!principal) throw new Error("no principal");
    await propose(principal, row.id, null, { kind: "stage", params: { stage: "contacted" } });
    const [waiting] = await db.select().from(oceanProposal).where(eq(oceanProposal.sourceId, grant.id));
    expect(waiting.state).toBe("pending");
    expect(await revokeGrant(adminId, grant.id)).toEqual({ ok: true });
    expect((await db.select().from(oceanProposal).where(eq(oceanProposal.id, waiting.id)))[0].state).toBe("expired");
    expect(await propose(principal, row.id, null, { kind: "stage", params: { stage: "lost" } })).toMatchObject({ ok: false });
    await db.delete(lead).where(eq(lead.id, row.id));
  });

  it.each([["mcp write", ["mcp", "offline_access", "write"]], ["mcp", ["mcp", "offline_access"]]])("a client that asks for %s stays signed in until it is disconnected", async (asked, granted) => {
    const page = await authorize(asked);
    expect(page.searchParams.get("scope")?.split(" ").sort()).toEqual(granted);
    const t = await connect(asked, granted.join(" "));
    expect(t.scope?.split(" ").sort()).toEqual(granted);
    const next = await refresh(t);
    expect(next.scope?.split(" ").sort()).toEqual(granted);
    expect((await who(next))?.scopes.toSorted()).toEqual(granted.filter((s) => s !== "offline_access"));
    const [grant] = await db.select().from(oauthGrant);
    await revokeGrant(memberId, grant.id);
    expect((await refresh(next)).status).toBe(400);
  });

  it("a scope without mcp, none or two are left as they came", async () => {
    const asked = async (scopes: string[]) => {
      const query = new URLSearchParams({ response_type: "code", client_id: CODE, redirect_uri: LOOPBACK, state: "s", code_challenge: sha(verifier), code_challenge_method: "S256", resource: mcpResource() });
      for (const scope of scopes) query.append("scope", scope);
      let seen: string[] = [];
      await authRoute(async (request) => ((seen = new URL(request.url).searchParams.getAll("scope")), new Response()), OAUTH_ROUTES)(new Request(`${base}/oauth2/authorize?${query}`));
      return seen;
    };
    for (const scopes of [[], ["write"], ["mcp", "write"], ["mcp offline_access"], ["mcpx"]]) expect(await asked(scopes)).toEqual(scopes);
    expect(await asked(["mcp"])).toEqual(["mcp offline_access"]);
  });

  it("nobody gets writing the client did not ask for", async () => {
    const answer = await consent("mcp offline_access", "mcp write offline_access");
    expect(answer?.url ?? "").not.toContain("code=");
    expect(await db.select().from(oauthGrant)).toEqual([]);
  });

  it("is asked again although they allowed the same before", async () => {
    await connect();
    expect((await authorize("mcp write offline_access")).pathname).toBe("/oauth/consent");
    expect((await authorize("mcp write offline_access", CODE, LOOPBACK, { prompt: "none" })).pathname).toBe("/oauth/consent");
  });

  it("is asked also when the library stopped on the way and dropped the question", async () => {
    await connect();
    expect(await db.select().from(oauthConsent)).toEqual([]);
    const page = await authorize("mcp write offline_access", CODE, LOOPBACK, { max_age: "1" });
    expect(page.searchParams.has("max_age")).toBe(false);
    // Past our door, as if the library stopped for a reason we do not know: it signs a query with nothing left to ask.
    await new Promise((done) => setTimeout(done, 2100));
    const query = new URLSearchParams({ response_type: "code", client_id: CODE, redirect_uri: LOOPBACK, scope: "mcp", state: "x&prompt=consent&y", code_challenge: sha(verifier), code_challenge_method: "S256", resource: mcpResource(), prompt: "consent", max_age: "1" });
    const stopped = new URL((await auth.handler(new Request(`${base}/oauth2/authorize?${query}`, { headers: { cookie } }))).headers.get("location") ?? "", origin());
    expect((await post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: stopped.search.slice(1) }, { cookie })).json).toMatchObject({ error: "invalid_request" });
    query.delete("prompt");
    const left = new URL((await auth.handler(new Request(`${base}/oauth2/authorize?${query}`, { headers: { cookie } }))).headers.get("location") ?? "", origin());
    expect([left.pathname, left.searchParams.get("prompt")]).toEqual(["/sign-in", null]);
    expect(await signIn(left.search.slice(1))).toMatchObject({ error: "invalid_request" });
    // The same as a list of pairs, where a text made of it would show the word.
    const pairs = [...left.searchParams];
    expect((await post("/sign-in/email", { email, password, oauth_query: pairs })).json).toMatchObject({ error: "invalid_request" });
    await db.delete(oauthConsent);
  });

  it("a session that did not begin just now gets no question and no code without the password", async () => {
    const begun = (minutes: number) => db.update(session).set({ createdAt: new Date(Date.now() - minutes * 60_000) }).where(eq(session.userId, memberId));
    await begun(14);
    const asked = await authorize("mcp");
    expect(asked.pathname).toBe("/oauth/consent");
    await begun(16);
    const page = await authorize("mcp");
    expect(page.pathname).toBe("/sign-in");
    // Neither with the address of the sign-in page, nor with a question it was shown while it was new.
    const answer = async (query: URL) => (await post("/oauth2/consent", { accept: true, scope: "mcp offline_access", oauth_query: query.search.slice(1) }, { cookie })).json;
    expect(await answer(page)).toMatchObject({ error: "invalid_request" });
    await begun(26);
    expect(await answer(asked)).toMatchObject({ error: "invalid_request" });
    expect(await db.select().from(oauthGrant)).toEqual([]);
    // With the password the same sign-in goes on to the question.
    expect(new URL((await signIn(page.search.slice(1))).url, origin()).pathname).toBe("/oauth/consent");
  });

  it("a question can be answered for 10 minutes, whenever in the 15 after the sign-in it was asked", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = Date.now();
      const at = (minutes: number) => vi.setSystemTime(start + minutes * 60_000);
      for (const [asked, answered, given] of [[0, 9, true], [0, 11, false], [14, 23, true], [14, 25, false]] as const) {
        at(0);
        await signIn();
        at(asked);
        const page = await authorize("mcp");
        expect(page.pathname).toBe("/oauth/consent");
        at(answered);
        // The page shows no question whose answer would be refused.
        expect(questionOver(page.searchParams.get("exp") ?? "")).toBe(!given);
        const { json } = await post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: page.search.slice(1) }, { cookie });
        // A code, not the way back to the sign-in page.
        expect(json.url?.startsWith(LOOPBACK) ? new URL(json.url).searchParams.has("code") : false, `asked ${asked}, answered ${answered}`).toBe(given);
      }
      expect(questionOver("")).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refusing gives nothing", async () => {
    const page = await authorize("mcp");
    const { json } = await post("/oauth2/consent", { accept: false, oauth_query: page.search.slice(1) }, { cookie });
    expect(new URL(json.url).searchParams.get("error")).toBe("access_denied");
  });

  it("only the session that was asked can answer", async () => {
    const page = await authorize("mcp");
    const asked = cookie;
    await signIn();
    expect(cookie).not.toBe(asked);
    const answer = (as: string) => post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: page.search.slice(1) }, { cookie: as });
    expect((await answer(cookie)).json).toMatchObject({ error: "invalid_request" });
    expect((await answer(asked)).json.url).toContain("code=");
  });

  it("another page cannot allow on their behalf", async () => {
    const page = await authorize("mcp");
    const { response } = await post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: page.search.slice(1) }, { cookie, origin: "https://claude.ai" });
    expect(response.status).toBe(403);
    expect((await post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: page.search.slice(1) }, { cookie, origin: "" })).response.status).toBe(403);
  });
});

describe("a refresh token", () => {
  it("used again at once gives the same pair, kept unreadable", async () => {
    const first = await connect();
    const second = await refresh(first);
    expect(await refresh(first)).toMatchObject({ status: 200, access_token: second.access_token, refresh_token: second.refresh_token });
    const [row] = await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.token, sha(first.refresh_token)));
    expect(row.rotationReplayResponse).toBeTruthy();
    expect(row.rotationReplayResponse).not.toContain(second.refresh_token);
    await cleanUpOauth(new Date(Date.now() + 31_000));
    expect((await db.select().from(oauthRefreshToken).where(eq(oauthRefreshToken.token, sha(first.refresh_token))))[0].rotationReplayResponse).toBeNull();
    expect(await who(second)).not.toBeNull();
  });

  it("used again later ends the whole sign-in", async () => {
    const first = await connect();
    const second = await refresh(first);
    await windowOver(first);
    expect(await refresh(first)).toMatchObject({ status: 400, error: "invalid_grant" });
    expect(await who(second)).toBeNull();
    expect((await refresh(second)).status).toBe(400);
    expect((await db.select().from(oauthGrant))[0].revokedAt).not.toBeNull();
  });

  it("used again later leaves the member's other computer alone", async () => {
    const first = await connect();
    const other = await connect();
    await refresh(first);
    await windowOver(first);
    await refresh(first);
    expect(await who(other)).not.toBeNull();
    expect((await refresh(other)).status).toBe(200);
  });

  it("does nothing for another client", async () => {
    const first = await connect();
    await refresh(first);
    expect((await refresh(first, WEB)).status).toBe(400);
  });

  it("does not work once the sign-in is revoked, also within the time for a repeated request", async () => {
    const first = await connect();
    const second = await refresh(first);
    const [grant] = await db.select().from(oauthGrant);
    await revokeGrant(memberId, grant.id);
    for (const t of [first, second]) {
      expect(await who(t)).toBeNull();
      expect((await refresh(t)).status).toBe(400);
    }
  });
});

describe("a sign-in ends", () => {
  const dead = async (t: Tokens) => {
    expect(await who(t)).toBeNull();
    expect((await rpc(t, "tools/list")).status).toBe(401);
    expect((await refresh(t)).status).toBe(400);
  };

  it("with a temporary password, and a code given out before it is worth nothing", async () => {
    const t = await connect();
    const code = new URL((await consent("mcp", "mcp")).url).searchParams.get("code") as string;
    const changed = await setTemporaryPassword(adminId, memberId);
    if (!changed.ok) throw new Error(changed.error);
    password = changed.password;
    await dead(t);
    const late = await redeem(code);
    expect(late.status).not.toBe(200);
    expect(late.access_token).toBeUndefined();
    await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, memberId));
  });

  it("with a deactivation, also after the member is back", async () => {
    const t = await connect();
    await deactivateMember(adminId, memberId);
    await dead(t);
    await reactivateMember(adminId, memberId);
    await dead(t);
    expect((await db.select().from(accountEvent).where(and(eq(accountEvent.type, "assistant_disconnected"), eq(accountEvent.actorId, adminId), eq(accountEvent.detail, "Claude Code (Olga)")))).length).toBeGreaterThan(0);
  });

  it("when the client gives its token back", async () => {
    const old = await connect();
    const t = await refresh(old);
    expect((await post("/oauth2/revoke", new URLSearchParams({ client_id: CODE, token: t.refresh_token }))).response.status).toBe(200);
    await dead(old);
    await dead(t);
    // One that was exchanged already ends its own sign-in too, and only that.
    const [older, other] = [await connect(), await connect()];
    const newer = await refresh(older);
    await windowOver(older);
    expect((await post("/oauth2/revoke", new URLSearchParams({ client_id: CODE, token: older.refresh_token }))).response.status).toBe(200);
    await dead(newer);
    expect(await who(other)).not.toBeNull();
    expect((await db.select().from(oauthGrant))[0].revokedAt).not.toBeNull();
  });

  it("when its code is used a second time", async () => {
    const code = new URL((await consent("mcp offline_access", "mcp offline_access")).url).searchParams.get("code") as string;
    const t = await redeem(code);
    expect(await who(t)).not.toBeNull();
    expect((await redeem(code)).status).toBe(400);
    await dead(t);
    expect((await db.select().from(oauthGrant))[0].revokedAt).not.toBeNull();
  });

  it("when nothing it has works any more", async () => {
    await connect();
    const kept = await connect();
    const [first] = await db.select().from(oauthGrant).orderBy(oauthGrant.createdAt).limit(1);
    for (const table of [oauthAccessToken, oauthRefreshToken]) await db.update(table).set({ expiresAt: new Date(0) }).where(eq(table.authorizationCodeId, first.authorizationCodeId));
    await cleanUpOauth();
    expect((await db.select().from(oauthGrant).where(eq(oauthGrant.id, first.id)))[0].revokedAt).not.toBeNull();
    expect(await who(kept)).not.toBeNull();
  });

  it("not when another one does", async () => {
    const mine = await connect();
    const web = await connect("mcp offline_access", "mcp offline_access", WEB, WEB_BACK);
    const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.clientId, CODE));
    await revokeGrant(memberId, grant.id);
    await dead(mine);
    expect(await who(web)).toMatchObject({ name: "Claude" });
    expect((await refresh(web, WEB)).status).toBe(200);
  });
});

describe("a token opens nothing", () => {
  it("when it expired, is meant for another address or needs a proof", async () => {
    const t = await connect();
    const change = (set: Partial<typeof oauthAccessToken.$inferInsert>) => db.update(oauthAccessToken).set(set);
    const [good] = await db.select().from(oauthAccessToken);
    for (const set of [{ expiresAt: new Date(0) }, { resources: [`${origin()}/api/v1`] }, { resources: null }, { confirmation: { jkt: "x" } }, { revoked: new Date() }]) {
      await change(set);
      expect(await who(t), JSON.stringify(set)).toBeNull();
      await change({ expiresAt: good.expiresAt, resources: good.resources, confirmation: null, revoked: null });
    }
    expect(await who(t)).not.toBeNull();
  });
});

describe("the doors", () => {
  it("only strangers' clients and addresses are refused on our own page", async () => {
    for (const [client, back, extra] of [["https://evil.example/c.json", "https://evil.example/cb", {}], [CODE, LOOPBACK, { resource: `${origin()}/api/v1` }], ["constructor", LOOPBACK, {}]] as const) {
      const to = await authorize("mcp", client, back, extra);
      expect(`${to.origin}${to.pathname}`).toBe(`${origin()}/oauth/error`);
    }
  });

  it.each([
    [CODE, "https://evil.example/callback"],
    [CODE, "http://evil.example:53187/callback"],
    [CODE, "http://localhost:53187/other"],
    [CODE, "https://localhost:53187/callback"],
    [WEB, "https://evil.example/api/mcp/auth_callback"],
    [WEB, "https://claude.ai/other"],
    [WEB, "http://claude.ai/api/mcp/auth_callback"],
    [WEB, "https://claude.ai.evil.example/api/mcp/auth_callback"],
    [WEB, `${WEB_BACK}?next=https://evil.example`],
  ])("%s may not send members back to %s", async (client, back) => {
    const to = await authorize("mcp", client, back);
    expect(`${to.origin}${to.pathname}`).toBe(`${origin()}/oauth/error`);
  });

  it.each([["none", { code_challenge: "", code_challenge_method: "" }], ["no method", { code_challenge_method: "" }], ["plain", { code_challenge: verifier, code_challenge_method: "plain" }]])("a sign-in without S256 is refused: %s", async (_name, extra) => {
    const query = new URLSearchParams({ response_type: "code", client_id: CODE, redirect_uri: LOOPBACK, scope: "mcp", state: "s", resource: mcpResource() });
    for (const [name, value] of Object.entries({ code_challenge: sha(verifier), ...extra })) if (value) query.set(name, value);
    const to = new URL((await route(new Request(`${base}/oauth2/authorize?${query}`, { headers: { cookie } }))).headers.get("location") ?? "", origin());
    expect(to.pathname).not.toBe("/oauth/consent");
    expect(to.searchParams.has("code")).toBe(false);
    expect(to.searchParams.get("error")).toBe("invalid_request");
  });

  it("a code is worth nothing without the verifier it was asked for with", async () => {
    const code = async () => new URL((await consent("mcp offline_access", "mcp offline_access")).url).searchParams.get("code") as string;
    for (const code_verifier of ["w".repeat(50), sha(verifier), ""]) {
      const answer = await token({ grant_type: "authorization_code", client_id: CODE, redirect_uri: LOOPBACK, code: await code(), ...(code_verifier ? { code_verifier } : {}) });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.access_token).toBeUndefined();
    }
    expect(await db.select().from(oauthGrant)).toEqual([]);
  });

  it.each([["POST", "/oauth2/register"], ["POST", "/oauth2//register"], ["POST", "/oauth2/%72egister"], ["POST", "/oauth2/token/"], ["POST", "/oauth2/authorize"], ["GET", "/oauth2/get-clients"], ["POST", "/oauth2/introspect"], ["POST", "/sign-up/email"], ["POST", "/x/%2e%2e/oauth2/create-client"], ["GET", "/ok"]])("%s %s is not there", async (method, path) => {
    const response = await route(new Request(base + path, { method, body: method === "POST" ? "{}" : undefined, headers: { "content-type": "application/json", origin: origin() } }));
    expect(response.status).toBe(404);
  });

  it("a token request that names an unlisted client never reaches the library", async () => {
    const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
    const strange = "https://claude.ai/x1";
    for (const body of [{ client_id: strange }, {}, { client_id: CODE, client_assertion: jwt({ iss: strange, sub: CODE }) }, { client_assertion: jwt({ iss: CODE, sub: strange }) }, { client_id: CODE, client_assertion: "nonsense" }]) {
      for (const path of ["/oauth2/token", "/oauth2/revoke"]) expect((await post(path, new URLSearchParams({ grant_type: "refresh_token", refresh_token: "x", token: "x", ...body } as Record<string, string>))).json).toEqual({ error: "invalid_client" });
    }
    expect((await post("/oauth2/token", { client_id: strange })).response.status).toBe(415);
    expect((await post("/oauth2/token", new URLSearchParams({ client_id: CODE, code: "x".repeat(70_000) }))).json).toEqual({ error: "invalid_request" });
  });

  it("no route takes a body of any size or type", async () => {
    expect((await post("/sign-in/email", { email, password, more: "x".repeat(70_000) })).response.status).toBe(413);
    expect((await post("/sign-in/email", new URLSearchParams({ email, password }), { origin: origin() })).response.status).toBe(415);
    // 64 KB of the units a parser may be slow at.
    for (const unit of ["&", "a&", "&a=", "%", "%41", "+", "client_id=x&"]) {
      const body = unit.repeat(Math.floor(65_000 / unit.length));
      const start = performance.now();
      const response = await route(new Request(`${base}/oauth2/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }));
      expect(response.status, unit).toBe(401);
      expect(performance.now() - start, unit).toBeLessThan(1000);
    }
  });

  it("an unexpected error is logged without its values", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...parts) => void lines.push(parts.map(String).join(" ")));
    const failing = authRoute(async () => Promise.reject(new Error(`Failed query: x\nparams: ${email}`)), SIGN_IN_ROUTES);
    expect((await failing(new Request(`${base}/get-session`))).status).toBe(500);
    // Also through the library itself: the broken query is one it runs.
    await db.execute(sql`alter table account rename to account_away`);
    try {
      expect((await post("/sign-in/email", { email, password })).response.status).toBe(500);
    } finally {
      await db.execute(sql`alter table account_away rename to account`);
      spy.mockRestore();
    }
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("\n")).not.toContain(email);
  });

  it("the documents name only what is open", async () => {
    const read = async (path: string) => (await wellKnown(auth.handler)(new Request(`${origin()}${path}`))).json();
    const server = await read("/.well-known/oauth-authorization-server/api/auth");
    expect(server).toMatchObject({ issuer: `${origin()}/api/auth`, code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: true });
    expect(server).not.toHaveProperty("registration_endpoint");
    expect(server).not.toHaveProperty("dpop_signing_alg_values_supported");
    expect(Object.keys(server).filter((name) => name.startsWith("introspection_"))).toEqual([]);
    expect([server.token_endpoint_auth_methods_supported, server.revocation_endpoint_auth_methods_supported]).toEqual([["none", "private_key_jwt"], ["none", "private_key_jwt"]]);
    // Every address it names is one we let in.
    for (const [name, address] of Object.entries(server)) if (name.endsWith("_endpoint")) expect(OAUTH_ROUTES.some((r) => r.endsWith(` ${new URL(String(address)).pathname}`)), name).toBe(true);
    expect(await read("/.well-known/oauth-protected-resource/api/mcp")).toMatchObject({ resource: mcpResource(), authorization_servers: [`${origin()}/api/auth`] });
  });
});

it("an own password change leaves assistants and keys working, also after a refresh", async () => {
  const t = await connect();
  const by = await signedIn(memberId);
  const made = await createKey(by.id, by.sessionId, { name: "Own", scopes: ["mcp"], days: 90 });
  if (!made.ok) throw new Error(made.error);
  const change = async (from: string, to: string) => {
    const [{ token: mine }] = await db.select({ token: session.token }).from(session).where(eq(session.userId, memberId)).limit(1);
    expect(await changeOwnPassword(memberId, mine, from, to)).toEqual({ ok: true });
  };
  await change(password, `${password}-new`);
  // The session it was allowed in is gone.
  expect(await db.$count(session, eq(session.userId, memberId))).toBe(0);
  expect((await tools(t)).length).toBeGreaterThan(0);
  const next = await refresh(t);
  expect(next.status).toBe(200);
  expect((await tools(next)).length).toBeGreaterThan(0);
  expect((await refresh(next)).status).toBe(200);
  expect((await tools({ ...t, access_token: made.key })).length).toBeGreaterThan(0);
  await signedIn(memberId);
  await change(`${password}-new`, password);
});

it("a password reset link ends it too", async () => {
  const t = await connect();
  const link = await requestPasswordReset(email);
  if (!link) throw new Error("no link");
  password = `next-${randomBytes(12).toString("hex")}`;
  expect(await resetPassword(link.token, password)).toMatchObject({ ok: true });
  expect(await who(t)).toBeNull();
});

describe("at the same moment", () => {
  /** Holds a row while both start, until each waits for a lock; then neither may fail because of the other. */
  const together = async (row: ReturnType<typeof sql>, first: () => Promise<unknown>, second: () => Promise<unknown>) => {
    const waiting = async (n: number) => {
      const locked = async () => Number((await db.execute(sql`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows[0].n);
      for (let i = 0; i < 200 && (await locked()) < n; i++) await new Promise((done) => setTimeout(done, 25));
      expect(await locked()).toBe(n);
    };
    let both: Promise<unknown>[] = [];
    await db.transaction(async (tx) => {
      await tx.execute(row);
      both = [first()];
      await waiting(1);
      both.push(second());
      await waiting(2);
    });
    return Promise.all(both);
  };
  const setPassword = async () => {
    const link = await requestPasswordReset(email);
    if (!link) throw new Error("no link");
    password = `next-${randomBytes(12).toString("hex")}`;
    return () => resetPassword(link.token, password);
  };

  it.each(["a reset link", "a temporary password", "a deactivation"])("%s and disconnecting the assistant both work", async (how) => {
    const t = await connect();
    const [grant] = await db.select().from(oauthGrant);
    const end = how === "a reset link" ? await setPassword() : how === "a deactivation" ? () => deactivateMember(adminId, memberId) : () => setTemporaryPassword(adminId, memberId);
    const [ended] = await together(sql`select 1 from oauth_access_token for update`, end, () => revokeGrant(adminId, grant.id));
    expect(ended).toMatchObject({ ok: true });
    expect(await who(t)).toBeNull();
    if (how === "a deactivation") await reactivateMember(adminId, memberId);
    if (how === "a temporary password") password = (ended as { password: string }).password;
    await db.update(user).set({ mustChangePassword: false }).where(eq(user.id, memberId));
  });

  it("a reset link and approving what the assistant proposed both work", async () => {
    const principal = await who(await connect());
    if (!principal) throw new Error("no principal");
    const [row] = await db.insert(lead).values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date(), source: "native", adAccountId: "1234567890", fullName: "Łucja Wrońska", answers: [] }).returning();
    const made = await propose(principal, row.id, null, { kind: "note", params: { text: "Oddzwonić" } });
    if (!made.ok) throw new Error(made.code);
    const reset = await setPassword();
    const done = await together(sql`select 1 from ocean_proposal where id = ${made.id} for update`, () => approveProposal(memberId, made.id, row.version), reset);
    expect(done).toMatchObject([{ ok: true }, { ok: true }]);
    await db.delete(lead).where(eq(lead.id, row.id));
  });

  it("a reset link and erasing the lead an assistant and a key made proposals about both work", async () => {
    const assistant = await who(await connect());
    if (!assistant) throw new Error("no principal");
    const [key] = await db.insert(apiKey).values({ name: "Klucz", scopes: ["mcp", "write"], hash: randomBytes(16).toString("hex"), last4: "abcd", createdById: memberId }).returning();
    const [row] = await db.insert(lead).values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date(), source: "native", adAccountId: "1234567890", fullName: "Łucja Wrońska", answers: [] }).returning();
    // A reset ends assistants before keys, so the key's proposal gets the lower id: the two orders differ.
    const [low, high] = [randomUUID(), randomUUID()].sort();
    for (const [principal, id] of [[{ id: key.id, name: "Klucz", scopes: ["mcp", "write"] }, low], [assistant, high]] as const) {
      const made = await propose(principal, row.id, null, { kind: "note", params: { text: "Oddzwonić" } });
      if (!made.ok) throw new Error(made.code);
      await db.update(oceanProposal).set({ id }).where(eq(oceanProposal.id, made.id));
    }
    const reset = await setPassword();
    const done = await together(sql`select 1 from ocean_proposal where id = ${low} for update`, () => eraseLead(row.id, adminId), reset);
    expect(done).toMatchObject([{ ok: true }, { ok: true }]);
    expect(await db.$count(oceanProposal, eq(oceanProposal.subjectId, row.id))).toBe(0);
    await db.delete(lead).where(eq(lead.id, row.id));
  });

  it.each(["the refresh first", "the reset first"])("a reset link and refreshing a token: %s, the reset goes through and nothing works after it", async (order) => {
    const t = await connect();
    const reset = await setPassword();
    const [a, b] = order === "the refresh first" ? [() => refresh(t), reset] : [reset, () => refresh(t)];
    const done = await together(sql`select 1 from oauth_refresh_token for update`, a, b);
    const [refreshed, ended] = (order === "the refresh first" ? done : done.toReversed()) as [Tokens, { ok: boolean }];
    expect(ended).toMatchObject({ ok: true });
    for (const tokens of [t, refreshed]) if (tokens.access_token) expect(await who(tokens)).toBeNull();
    if (refreshed.refresh_token) expect(await who(await refresh(refreshed))).toBeNull();
  });

  it("a code being given out while a reset ends the session is worth nothing", async () => {
    await db.execute(sql.raw("create function hold_code() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(7340022); return new; end $$; create trigger hold_code before insert on verification for each row execute function hold_code()"));
    try {
      const page = await authorize("mcp");
      const reset = await setPassword();
      let answer: ReturnType<typeof post> | undefined;
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(7340022)`);
        answer = post("/oauth2/consent", { accept: true, scope: "mcp", oauth_query: page.search.slice(1) }, { cookie });
        await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows.length).toBe(1), { timeout: 10_000 });
        expect(await reset()).toMatchObject({ ok: true });
      });
      const url = (await answer)?.json?.url as string | undefined;
      const code = url && new URL(url, origin()).searchParams.get("code");
      expect(code).toBeTruthy();
      expect((await redeem(code as string)).status).toBe(400);
      expect(await db.select().from(oauthGrant)).toEqual([]);
    } finally {
      await db.execute(sql.raw("drop trigger hold_code on verification; drop function hold_code"));
    }
  });
});
