import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hashApiKey } from "@/lib/ocean/api-key";
import { eq, inArray, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adChange, adDay, apiKey, campaign, lead, leadEvent, oceanInbox, session, user } from "@/db/schema";
import { api } from "@/lib/connect/api";
import { createKey, listKeys, revokeKey, workingKeys } from "@/lib/connect/keys";
import { db } from "@/lib/db";
import { eraseLead } from "@/lib/leads";
import { encodeCursor } from "@/lib/ocean/rest";
import { createMember, deactivateMember, requestPasswordReset, resetPassword } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";

// These tests own the ads and leads tables of the local database (stop the compose worker first).
const tag = randomBytes(4).toString("hex");
let memberId = "";
let leaverId = "";
const keys = { read: "", pii: "", write: "" };
// The change history cannot be deleted: each test looks at its own object.
const objectId = () => String(Math.floor(1e14 + Math.random() * 8e14));

const call = async (key: string | null, path: string, init: { method?: string; body?: unknown; idempotency?: string } = {}) => {
  const response = await api.handle(
    new Request(`http://localhost/api/v1${path}`, {
      method: init.method ?? "GET",
      headers: { ...(key && { authorization: `Bearer ${key}` }), ...(init.idempotency && { "idempotency-key": init.idempotency }) },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
    }),
  );
  return { status: response.status, body: await response.json() };
};
const signIn = async (member: string) => {
  const id = randomUUID();
  await db.insert(session).values({ id, token: randomUUID(), userId: member, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  return id;
};
const make = async (scopes: string[], member = memberId) => {
  const made = await createKey(member, await signIn(member), { name: `Key ${tag}`, scopes, days: 90 });
  if (!made.ok) throw new Error(made.error);
  return made.key;
};

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  for (const name of ["api", "leaver"]) {
    const made = await createMember(`${name}.${tag}@example.com`, `Api ${name}`, `pass-${randomBytes(12).toString("hex")}`);
    if (!made.ok) throw new Error(made.error);
    if (name === "api") memberId = made.userId;
    else leaverId = made.userId;
  }
  keys.read = await make(["read"]);
  keys.pii = await make(["read", "pii:read"]);
  keys.write = await make(["read", "write"]);
});

beforeEach(async () => {
  await clean();
  await db.insert(adAccount).values({ id: "901", name: "Garden", status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true, storedSince: "2026-12-01", lastSyncedAt: new Date() });
  await db.insert(campaign).values({ id: "71", adAccountId: "901", name: "Spring" });
  await db.insert(ad).values({ id: "11", adAccountId: "901", campaignId: "71", adsetId: "61", name: "Carousel" });
  await db.insert(adDay).values({ adId: "11", day: "2026-12-01", adAccountId: "901", campaignId: "71", adsetId: "61", spend: "100.50", impressions: BigInt(1000), clicks: BigInt(20) });
});

afterAll(async () => {
  await clean();
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

const addLead = async (extra: Partial<typeof lead.$inferInsert> = {}) => {
  const [row] = await db
    .insert(lead)
    .values({
      metaLeadId: randomUUID(),
      source: "zernio",
      adAccountId: "901",
      campaignId: "71",
      adsetId: "61",
      adId: "11",
      createdTime: new Date("2026-12-01T10:00:00Z"),
      fullName: "Anna Secret",
      email: "anna.secret@example.com",
      phone: "+48600999111",
      crmRef: "https://crm.example/anna",
      answers: [{ key: "budget", question: "Budget", answer: "secret answer" }],
      ...extra,
    })
    .returning();
  return row;
};
const SECRETS = ["Anna Secret", "anna.secret@example.com", "+48600999111", "secret answer", "crm.example", "secret note", "Api api"];

describe("keys", () => {
  it("work until revoked, expired, or their creator leaves", async () => {
    expect((await call(keys.read, "/ad-accounts")).status).toBe(200);
    expect((await call(null, "/ad-accounts")).status).toBe(401);
    expect((await call(`${keys.read.slice(0, -4)}AAAA`, "/ad-accounts")).status).toBe(401);

    const revoked = await make(["read"]);
    const row = (await listKeys()).find((k) => k.last4 === revoked.slice(-4))!;
    expect(await revokeKey(memberId, row.id)).toEqual({ ok: true });
    expect(await revokeKey(memberId, row.id)).toEqual({ ok: false, error: "not_found" });
    expect((await call(revoked, "/ad-accounts")).status).toBe(401);

    const expired = await make(["read"]);
    await db.update(apiKey).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(apiKey.last4, expired.slice(-4)));
    expect((await call(expired, "/ad-accounts")).status).toBe(401);
    expect((await listKeys()).find((k) => k.last4 === expired.slice(-4))).toMatchObject({ expired: true });

    // The three keys of the other tests; the revoked and the expired one do not count.
    expect(await workingKeys(memberId)).toBe(3);

    const left = await make(["read"], leaverId);
    expect((await call(left, "/ad-accounts")).status).toBe(200);
    expect(await deactivateMember(memberId, leaverId)).toEqual({ ok: true });
    expect((await call(left, "/ad-accounts")).status).toBe(401);
    // Coming back does not bring the key back.
    await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, leaverId));
    expect((await call(left, "/ad-accounts")).status).toBe(401);
  });

  it("are stored only as a hash, and record their last use", async () => {
    const [row] = await db.select().from(apiKey).where(eq(apiKey.last4, keys.read.slice(-4)));
    expect(JSON.stringify(row)).not.toContain(keys.read);
    expect(row.lastUsedAt).not.toBeNull();
  });

  it("cannot be made by a session a password reset is ending", async () => {
    const [{ email }] = await db.select({ email: user.email }).from(user).where(eq(user.id, memberId));
    const input = { name: `Race ${tag}`, scopes: ["read"], days: null };
    const before = await workingKeys(memberId);
    const kept = await db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.createdById, memberId));
    // The reset holds the member's row; the key waits for it and then finds no session.
    const stolen = await signIn(memberId);
    let late: ReturnType<typeof createKey> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(user).where(eq(user.id, memberId)).for("update");
      late = createKey(memberId, stolen, input);
      await new Promise((done) => setTimeout(done, 100));
      await tx.delete(session).where(eq(session.userId, memberId));
    });
    expect(await late).toEqual({ ok: false, error: "unauthorized" });
    expect(await workingKeys(memberId)).toBe(before);

    // Whichever comes first, no key of the old session works afterwards.
    for (let i = 0; i < 8; i++) {
      const link = await requestPasswordReset(email);
      const old = await signIn(memberId);
      await Promise.all([resetPassword(link!.token, `pass-${randomBytes(12).toString("hex")}`), createKey(memberId, old, input)]);
      expect(await workingKeys(memberId)).toBe(0);
      await db.delete(apiKey).where(eq(apiKey.name, input.name));
    }
    // The other tests go on with their keys.
    await db.update(apiKey).set({ revokedAt: null }).where(inArray(apiKey.id, kept.map((k) => k.id)));
    expect(await createKey(memberId, await signIn(leaverId), input)).toEqual({ ok: false, error: "unauthorized" });
    expect(await createKey(memberId, "none", input)).toEqual({ ok: false, error: "unauthorized" });
  });

  it("need a name, read access and a known scope", async () => {
    const current = await signIn(memberId);
    expect(await createKey(memberId, current, { name: " ", scopes: ["read"], days: 90 })).toEqual({ ok: false, error: "key_name_invalid" });
    for (const scopes of [[], ["write"], ["read", "mcp"], ["mcp", "pii:read"], ["mcp", "write"], ["read", "admin"]]) expect(await createKey(memberId, current, { name: `x ${tag}`, scopes, days: 90 })).toEqual({ ok: false, error: "invalid" });
    expect(await createKey(memberId, current, { name: `x ${tag}`, scopes: ["read"], days: 9999 })).toEqual({ ok: false, error: "invalid" });
  });
});

it("a key for AI assistants does not open the API, or it would get past the tokens", async () => {
  const assistant = await make(["mcp"]);
  const row = await addLead();
  expect((await call(assistant, "/leads")).status).toBe(401);
  expect((await call(assistant, `/leads/${row.id}`, { method: "PATCH", body: { version: row.version, stage: "contacted" } })).status).toBe(401);
  // The database refuses a mixed key too.
  for (const scopes of [["read", "mcp"], ["mcp", "pii:read"], ["write"], []]) await expect(db.update(apiKey).set({ scopes }).where(eq(apiKey.hash, hashApiKey(assistant)))).rejects.toThrow("Failed query");
});

describe("reading", () => {
  it("gives no personal data without pii:read, anywhere", async () => {
    const row = await addLead({ ownerId: memberId });
    const changed = objectId();
    await db.insert(leadEvent).values({ leadId: row.id, type: "note", actorId: memberId, body: "secret note" });
    await db.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: "901", objectType: "ad", objectId: changed, objectName: "Carousel", field: "status", before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID() });
    const paths = ["/ad-accounts", "/leads", `/leads/${row.id}`, `/changes?objectId=${changed}`, "/alerts", "/stats?currency=PLN"];
    for (const path of paths) {
      const plain = await call(keys.read, path);
      expect([path, plain.status]).toEqual([path, 200]);
      for (const secret of SECRETS) expect(JSON.stringify(plain.body)).not.toContain(secret);
    }
    const full = JSON.stringify((await call(keys.pii, `/leads/${row.id}`)).body);
    for (const secret of SECRETS) expect(full).toContain(secret);
    expect((await call(keys.pii, `/changes?objectId=${changed}`)).body.items[0]).toMatchObject({ memberName: "Api api", field: "status" });
  });

  it("adds up statistics in the smallest unit of the currency", async () => {
    await addLead();
    await addLead({ stage: "won", wonAt: new Date(), qualifiedAt: new Date(), value: "1900.00", currency: "PLN" });
    await knowLeads();
    const range = "since=2026-12-01&until=2026-12-02";
    expect((await call(keys.read, `/stats?adAccountId=901&${range}`)).body).toMatchObject({ currency: "PLN", spendMinor: 10050, revenueMinor: 190000, leads: 2, won: 1, costPerLeadMinor: 5025, customerCostMinor: 10050 });
    expect((await call(keys.read, `/stats/trend?currency=PLN&${range}`)).body.items).toEqual([{ day: "2026-12-01", spendMinor: 10050, leads: 2 }, { day: "2026-12-02", spendMinor: 0, leads: 0 }]);
    expect((await call(keys.read, `/stats/breakdown?currency=PLN&level=ad&${range}`)).body.items).toEqual([expect.objectContaining({ id: "11", name: "Carousel", campaignName: "Spring", spendMinor: 10050, leads: 2 })]);
    expect((await call(keys.read, `/ad-accounts/901/analysis?${range}`)).body).toMatchObject({ since: "2026-12-01", currency: "PLN", basis: { kind: "average", costPerLeadMinor: 5025 }, items: [{ id: "11", lane: expect.any(String), spendMinor: 10050, purchases: null, purchaseValueMinor: null, roasMeta: null, revenueMinor: 190000, roasLeads: 1900 / 100.5 }] });
  });

  it("refuses filters it does not understand", async () => {
    for (const path of ["/stats", "/stats?adAccountId=901&currency=PLN", "/stats?currency=PLN&since=2026-12-01", "/stats?currency=PLN&since=2026-12-02&until=2026-12-01", "/stats?currency=PLN&since=2024-01-01&until=2026-01-01", "/ad-accounts/901/analysis?since=2026-12-01", "/leads?stage=lead", "/leads?cursor=abc", "/changes?cursor=abc", "/leads?updatedSince=yesterday", "/leads?updatedSince=0000-01-01T00:00:00Z", `/leads?cursor=${encodeCursor({ createdTime: "0000-01-01T00:00:00Z", id: randomUUID() })}`]) {
      expect([path, (await call(keys.read, path)).status]).toEqual([path, 400]);
    }
    for (const path of ["/stats?currency=EUR", "/stats?adAccountId=902", "/ad-accounts/902/analysis", `/leads/${randomUUID()}`]) expect([path, (await call(keys.read, path)).status]).toEqual([path, 404]);
  });

  it("pages through leads and changes without gaps or repeats", async () => {
    // Two leads share a time: the id decides.
    const times = ["2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z", "2026-12-02T10:00:00Z", "2026-12-03T10:00:00Z", "2026-12-04T10:00:00Z"];
    for (const t of times) await addLead({ createdTime: new Date(t) });
    const changed = objectId();
    // One transaction: the rows share their time to the microsecond (an object has one pending change at a time).
    await db.transaction(async (tx) => {
      for (let i = 0; i < 5; i++) {
        const [row] = await tx.insert(adChange).values({ connectionId: randomUUID(), source: "native", adAccountId: "901", objectType: "ad", objectId: changed, objectName: "Carousel", field: "status", before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID() }).returning({ id: adChange.id });
        await tx.update(adChange).set({ state: "failed" }).where(eq(adChange.id, row.id));
      }
    });
    for (const path of ["/leads?limit=2", `/changes?objectId=${changed}&limit=2`]) {
      const ids: string[] = [];
      let cursor = "";
      let pages = 0;
      do {
        const { body } = await call(keys.read, `${path}${cursor && `&cursor=${cursor}`}`);
        ids.push(...body.items.map((i: { id: string }) => i.id));
        cursor = body.nextCursor ?? "";
        pages += 1;
      } while (cursor && pages < 10);
      expect([pages, ids.length, new Set(ids).size]).toEqual([3, 5, 5]);
    }
  });

  it("tells what an edit changed and what a copy is called, never the targeting spec or the ids behind them", async () => {
    const changed = objectId();
    const spec = { geo_locations: { countries: ["PL"], cities: [{ key: "2657001", name: "Poznań", radius: 20, distance_unit: "kilometer" }] }, custom_audiences: [{ id: "238555", name: "Klienci VIP" }], excluded_custom_audiences: [{ id: "238556" }] };
    const cities = Array.from({ length: 60 }, (_, i) => ({ key: `${i}`, name: `City ${i}` }));
    const row = { connectionId: randomUUID(), source: "native" as const, adAccountId: "901", objectType: "adset" as const, objectId: changed, objectName: "Set", requestedBy: memberId };
    const sides = [
      { field: "edit" as const, currency: "PLN", before: JSON.stringify({ name: "A", targeting: spec }), after: JSON.stringify({ name: "B", targeting: { ...spec, geo_locations: { cities } } }) },
      { field: "copy" as const, before: JSON.stringify({ name: "Set", adsets: [], ads: [["7777001", changed]] }), after: "Set copy" },
    ];
    for (const side of sides) {
      const [{ id }] = await db.insert(adChange).values({ ...row, ...side, idempotencyKey: randomUUID() }).returning({ id: adChange.id });
      await db.update(adChange).set({ state: "failed", errorCode: "edit_not_kept", readBack: JSON.stringify({ targeting: spec }) }).where(eq(adChange.id, id));
    }
    const { status, body } = await call(keys.read, `/changes?objectId=${changed}`);
    expect(status).toBe(200);
    const [copy, edit] = body.items;
    expect(copy).toMatchObject({ field: "copy", before: "", after: "Set copy" });
    expect(JSON.parse(edit.before)).toEqual({ name: "A", places: ["PL", "Poznań (+20 km)"] });
    const after = JSON.parse(edit.after);
    expect([after.name, after.places.length, after.places.at(-1)]).toEqual(["B", 51, "and 10 more"]);
    expect(JSON.stringify(body)).not.toMatch(/238555|Klienci|238556|7777001|geo_locations/);
    // The same fields as for every kind of change (memberName only for a key that may see names).
    expect(Object.keys(edit).sort()).toEqual(["actor", "adAccountId", "after", "before", "currency", "errorCode", "field", "id", "objectId", "objectName", "objectType", "requestedAt", "state"]);
  });

  it("finds what changed since, and hides leads not known to be ours", async () => {
    const old = await addLead();
    await db.execute(sql`alter table lead disable trigger lead_touch`);
    await db.update(lead).set({ updatedAt: new Date("2026-12-01T00:00:00Z") }).where(eq(lead.id, old.id));
    await db.execute(sql`alter table lead enable trigger lead_touch`);
    const fresh = await addLead();
    const foreign = await addLead({ adAccountId: null });
    const { body } = await call(keys.read, "/leads?updatedSince=2026-12-02T00:00:00Z");
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([fresh.id]);
    expect((await call(keys.read, `/leads/${foreign.id}`)).status).toBe(404);
  });
});

describe("writing", () => {
  it("changes a lead at the version that was read, all or nothing, under the key's name", async () => {
    const row = await addLead();
    const patch = (body: object, key = keys.write) => call(key, `/leads/${row.id}`, { method: "PATCH", body });
    expect((await patch({ version: row.version, stage: "qualified" }, keys.read)).status).toBe(403);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    expect(await patch({ version: row.version, stage: "won", valueMinor: 190050, currency: "PLN", followUpAt: later })).toEqual({ status: 200, body: { id: row.id, version: row.version + 2 } });
    const [after] = await db.select().from(lead).where(eq(lead.id, row.id));
    expect(after).toMatchObject({ stage: "won", value: "1900.50", currency: "PLN" });
    expect(await patch({ version: row.version, stage: "lost" })).toMatchObject({ status: 409, body: { error: { code: "version_conflict" } } });
    // The follow-up is refused, so the stage does not change either.
    expect(await patch({ version: after.version, stage: "lost", followUpAt: "2020-01-01T00:00:00Z" })).toMatchObject({ status: 422, body: { error: { code: "follow_up_invalid" } } });
    expect((await db.select().from(lead).where(eq(lead.id, row.id)))[0]).toMatchObject({ stage: "won", version: after.version });
    for (const body of [{ version: after.version, valueMinor: 5 }, { version: after.version, valueMinor: null, currency: "PLN" }]) expect((await patch(body)).status).toBe(422);
    for (const body of [{ stage: "won" }, { version: after.version, ownerId: memberId }, { version: after.version, valueMinor: 1.5, currency: "PLN" }]) expect((await patch(body)).status).toBe(400);
    const { history } = (await call(keys.read, `/leads/${row.id}`)).body;
    expect(history.map((e: { author: unknown }) => e.author)).toEqual(history.map(() => ({ kind: "api_key", id: null, originName: `Key ${tag}` })));
  });

  it("applies the same request once and refuses another one under its key", async () => {
    const row = await addLead();
    const post = (what: string, body: object, idempotency: string) => call(keys.write, `/leads/${row.id}/${what}`, { method: "POST", body, idempotency });
    const id = randomUUID();
    const all = await Promise.all([1, 2, 3].map(() => post("notes", { text: "secret note" }, id)));
    expect(all.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await db.select().from(leadEvent).where(eq(leadEvent.leadId, row.id))).filter((e) => e.type === "note")).toHaveLength(1);
    expect(await post("notes", { text: "other" }, id)).toMatchObject({ status: 422, body: { error: { code: "idempotency_key_reused" } } });
    // Neither the text nor the client's id is stored, nor a hash of them anyone could compute.
    const stored = JSON.stringify(await db.select().from(oceanInbox).where(sql`${oceanInbox.result}->>'leadId' = ${row.id}`));
    expect(stored).toContain("lead.note");
    for (const value of ["secret note", id]) {
      expect(stored).not.toContain(value);
      expect(stored).not.toContain(createHash("sha256").update(value).digest("hex"));
    }

    const contact = randomUUID();
    const first = await post("contacts", { kind: "call", note: "talked" }, contact);
    expect(first).toEqual({ status: 201, body: { leadId: row.id, version: row.version + 1 } });
    expect(await post("contacts", { kind: "call", note: "talked" }, contact)).toEqual(first);
    expect((await db.select().from(lead).where(eq(lead.id, row.id)))[0]).toMatchObject({ stage: "contacted", version: row.version + 1 });
  });

  it("recognises a repeated request after the encryption key was rotated", async () => {
    const row = await addLead();
    const id = randomUUID();
    const post = (body: object) => call(keys.write, `/leads/${row.id}/contacts`, { method: "POST", body, idempotency: id });
    const first = await post({ kind: "call" });
    const original = process.env.ENCRYPTION_KEYS;
    process.env.ENCRYPTION_KEYS = `rotated:${randomBytes(32).toString("base64")},${original}`;
    try {
      expect(await post({ kind: "call" })).toEqual(first);
      expect((await post({ kind: "email" })).status).toBe(422);
    } finally {
      process.env.ENCRYPTION_KEYS = original;
    }
    expect((await db.select().from(leadEvent).where(eq(leadEvent.leadId, row.id))).filter((e) => e.type === "contact")).toHaveLength(1);
  });

  it("does not run out of database connections under many writes at once", async () => {
    // The pool has 10: a write that asked for a second connection inside its transaction would stop here.
    const rows = await Promise.all(Array.from({ length: 30 }, () => addLead()));
    const all = await Promise.all(rows.map((row, i) => (i % 2 ? call(keys.write, `/leads/${row.id}/notes`, { method: "POST", body: { text: "x" }, idempotency: randomUUID() }) : call(keys.write, `/leads/${row.id}`, { method: "PATCH", body: { version: row.version, stage: "contacted", followUpAt: new Date(Date.now() + 3_600_000).toISOString() } }))));
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([200, 201]));
  }, 15_000);

  it("keeps amounts right in currencies with other decimals", async () => {
    const row = await addLead();
    const patch = (version: number, valueMinor: number, currency: string) => call(keys.write, `/leads/${row.id}`, { method: "PATCH", body: { version, stage: "won", valueMinor, currency } });
    const stored: string[] = [];
    let version = row.version;
    for (const [valueMinor, currency] of [[190000, "HUF"], [1900, "JPY"], [1230, "KWD"]] as const) {
      const done = await patch(version, valueMinor, currency);
      expect([currency, done.status]).toEqual([currency, 200]);
      version = done.body.version;
      const { body } = await call(keys.read, `/leads/${row.id}`);
      expect([body.valueMinor, body.currency]).toEqual([valueMinor, currency]);
      stored.push((await db.select({ value: lead.value }).from(lead).where(eq(lead.id, row.id)))[0].value!);
    }
    expect(stored).toEqual(["1900.00", "1900.00", "1.23"]);
    expect(await patch(version, 1234, "KWD")).toMatchObject({ status: 422, body: { error: { code: "value_invalid" } } });
    // An amount JSON cannot carry exactly is left out; the lead still comes.
    await db.update(lead).set({ value: "9999999999999.99", currency: "KWD" }).where(eq(lead.id, row.id));
    expect(await call(keys.read, `/leads/${row.id}`)).toMatchObject({ status: 200, body: { valueMinor: null, currency: "KWD" } });
  });

  it("forgets the requests about an erased lead", async () => {
    const row = await addLead();
    const id = randomUUID();
    expect((await call(keys.write, `/leads/${row.id}/notes`, { method: "POST", body: { text: "600100200" }, idempotency: id })).status).toBe(201);
    expect((await call(keys.write, `/leads/${row.id.toUpperCase()}/notes`, { method: "POST", body: { text: "600100201" }, idempotency: randomUUID() })).status).toBe(201);
    // As an older version stored it.
    await db.insert(oceanInbox).values({ sourceId: randomUUID(), eventId: "x", type: "lead.note", requestHash: "y", status: 201, result: { leadId: row.id.toUpperCase() } });
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(oceanInbox).where(sql`lower(${oceanInbox.result}->>'leadId') = ${row.id}`)).toEqual([]);
  });

  it("a key revoked while its write waits for the lead changes nothing", async () => {
    const row = await addLead();
    for (const [path, method, body] of [["", "PATCH", { version: 1, stage: "contacted" }], ["/notes", "POST", { text: "x" }], ["/contacts", "POST", { kind: "call" }]] as const) {
      const [{ id }] = await db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.hash, hashApiKey(keys.write)));
      let answered: ReturnType<typeof call> | undefined;
      await db.transaction(async (tx) => {
        await tx.update(apiKey).set({ revokedAt: new Date() }).where(eq(apiKey.id, id));
        answered = call(keys.write, `/leads/${row.id}${path}`, { method, body, ...(method === "POST" && { idempotency: randomUUID() }) });
        await vi.waitFor(async () => expect((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rows).toHaveLength(1), { timeout: 10_000 });
      });
      expect(await answered, path).toMatchObject({ status: 409, body: { error: { code: "key_revoked" } } });
      await db.update(apiKey).set({ revokedAt: null }).where(eq(apiKey.id, id));
    }
    expect(await db.select().from(leadEvent).where(eq(leadEvent.leadId, row.id))).toEqual([]);
  });

  it("does not remember a refused request, so it can be sent again", async () => {
    const row = await addLead({ erasedAt: new Date() });
    const id = randomUUID();
    const post = () => call(keys.write, `/leads/${row.id}/notes`, { method: "POST", body: { text: "x" }, idempotency: id });
    expect(await post()).toMatchObject({ status: 422, body: { error: { code: "erased" } } });
    await db.update(lead).set({ erasedAt: null }).where(eq(lead.id, row.id));
    expect((await post()).status).toBe(201);
  });
});
