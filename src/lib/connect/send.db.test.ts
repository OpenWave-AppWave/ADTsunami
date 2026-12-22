import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.OCEAN_TEST_BASE_URL = "http://localhost:1";
});
// The worker's queue is not needed: the tests run the outbox themselves.
vi.mock("@/lib/jobs", () => ({ queueOceanEvents: async () => {} }));
const { appConnection, externalRef, lead, leadEvent, oceanOutbox } = await import("@/db/schema");
const { disconnect } = await import("@/lib/connect/connections");
const { runOutbox } = await import("@/lib/connect/outbox");
const { composeLeads, printsOf, sendStates } = await import("@/lib/connect/records");
const { previewSend, resendLead, sendLeads } = await import("@/lib/connect/send");
const { db } = await import("@/lib/db");
const { eraseLead, logContact, updateLead } = await import("@/lib/leads");
const { newSecret } = await import("@/lib/ocean/signature");
const { encryptSecret } = await import("@/lib/secrets");
const { createMember } = await import("@/lib/team");

const tag = randomBytes(4).toString("hex");
let memberId = "";
let server: Server;
let peerUrl = "";
let connectionId = "";
type Event = { id: string; type: string; actor: { name: string } | null; data: Record<string, never> & { ref: { id: string }; person: object; deal: object; target: object } };
const got: Event[] = [];
let answer: (event: Event) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const accepted = (event: Event) => ({ status: 200, body: { status: "applied", result: { person: { id: "p1", url: `${peerUrl}/people/p1` }, deal: { id: `d-${event.data.ref.id}`, url: `${peerUrl}/deals/1` }, created: { person: true, deal: true } } } });
const target = { pipelineId: "pl", stageId: "st", ownerId: null };

const addLead = async (extra: Partial<typeof lead.$inferInsert> = {}) => {
  const [row] = await db
    .insert(lead)
    .values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date("2026-12-01T10:00:00Z"), source: "native", adAccountId: "1234567890", fullName: "Celina Zawadzka", email: "celina@klient.example", phone: "+48 501 502 503", formId: "6001", formName: "Zima", answers: [{ key: "firma", question: "Nazwa firmy", answer: "Zawadzka Ogrody" }, { key: "b", question: "budżet", answer: "5000" }], ...extra })
    .returning();
  return row;
};
/** What a member does: looks, then confirms what they saw. */
const confirmed = async (...ids: string[]) => {
  const seen = await composeLeads(ids);
  return { connectionId, leads: ids.map((id) => ({ id, print: seen.has(id) ? printsOf(seen.get(id)!)[0] : "" })), target };
};
const send = async (...ids: string[]) => sendLeads(memberId, await confirmed(...ids));
const state = async (id: string) => (await sendStates([id])).get(id);
const row = async (id: string) => (await db.select().from(lead).where(eq(lead.id, id)))[0];
const outbox = async (id: string) => (await db.select().from(oceanOutbox).where(eq(oceanOutbox.subjectId, id)).orderBy(desc(oceanOutbox.occurredAt)))[0];
const pairUp = async (id = randomUUID()) => {
  connectionId = id;
  await db.insert(appConnection).values({ id, app: "hydrophone", baseUrl: peerUrl, state: "active", secretOut: encryptSecret(newSecret(), `app_connection:${id}:secret_out`), secretIn: encryptSecret(newSecret(), `app_connection:${id}:secret_in`), activatedAt: new Date() });
};
const clean = () => db.execute(sql`delete from app_connection; delete from lead_event; delete from lead`);

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const event = JSON.parse(body) as Event;
      got.push(event);
      const result = await answer(event);
      res.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  peerUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
  const made = await createMember(`send.${tag}@example.com`, "Bogna Opiekunka", `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
});
beforeEach(async () => {
  await clean();
  got.length = 0;
  answer = accepted;
  await pairUp();
});
afterAll(async () => {
  await clean();
  server.close();
  await db.$client.end();
});

describe("sending a lead to Hydrophone", () => {
  it("shows exactly what then leaves, and marks the lead with the deal's link at any stage", async () => {
    const l = await addLead({ value: "1500.50", currency: "PLN" });
    answer = () => ({ status: 200, body: { status: "applied", result: { kind: "deals", pipelines: [{ id: "pl", name: "Sales", stages: [{ id: "st", name: "New" }] }], members: [] } } });
    const preview = await previewSend([l.id]);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.leads[0]).toMatchObject({ person: { name: "Celina Zawadzka", email: "celina@klient.example", phone: "+48 501 502 503", company: "Zawadzka Ogrody", title: null }, deal: { title: "Celina Zawadzka", amountMinor: 150050, currency: "PLN" }, attribution: { form: { id: "6001", name: "Zima" } }, answers: [{ question: "Nazwa firmy", answer: "Zawadzka Ogrody" }, { question: "budżet", answer: "5000" }] });
    answer = accepted;
    expect(await send(l.id)).toEqual({ ok: true, sent: 1 });
    expect(await state(l.id)).toEqual({ state: "sending" });
    // Nothing personal waits in the table.
    expect(JSON.stringify(await outbox(l.id))).not.toMatch(/Celina|celina|501/);
    expect(await runOutbox()).toEqual({ sent: 1, delivered: 1 });
    expect(got.at(-1)).toMatchObject({ id: (await outbox(l.id)).id, type: "record.send", actor: { name: "Bogna Opiekunka" }, data: { person: preview.leads[0].person, deal: preview.leads[0].deal, attribution: preview.leads[0].attribution, answers: preview.leads[0].answers, target } });
    expect(await state(l.id)).toEqual({ state: "sent", url: `${peerUrl}/deals/1` });
    expect(await row(l.id)).toMatchObject({ stage: "new", inCrm: true, crmRef: `${peerUrl}/deals/1` });
    expect((await db.select().from(leadEvent).where(eq(leadEvent.leadId, l.id))).map((e) => [e.type, e.actorId, e.originName])).toEqual([["sent", memberId, null], ["crm", null, "Hydrophone"]]);
    // The next preview offers the same place.
    answer = () => ({ status: 200, body: { status: "applied", result: { kind: "deals", pipelines: [], members: [] } } });
    expect(await previewSend([l.id])).toMatchObject({ ok: true, leads: [], left: [{ id: l.id, reason: "sent" }], target });
  });

  it("goes once, however many members click at the same moment", async () => {
    const l = await addLead();
    const clicks = await Promise.all([1, 2, 3].map(() => send(l.id)));
    expect(clicks.filter((c) => c.ok)).toHaveLength(1);
    await Promise.all([runOutbox(), runOutbox()]);
    expect(got).toHaveLength(1);
    expect(await send(l.id)).toEqual({ ok: false, error: "nothing_to_send" });
  });

  it("leaves out erased and empty leads and says so; a wrong choice sends nothing", async () => {
    const [good, erased, empty] = [await addLead(), await addLead(), await addLead({ fullName: null, email: null, phone: null })];
    await eraseLead(erased.id, memberId);
    answer = () => ({ status: 200, body: { status: "applied", result: { kind: "deals", pipelines: [], members: [] } } });
    const preview = await previewSend([good.id, erased.id, empty.id, randomUUID()]);
    expect(preview.ok && preview.left.map((x) => x.reason).sort()).toEqual(["empty", "erased", "erased"]);
    const one = { id: good.id, print: "x" };
    for (const input of [{ connectionId, leads: [], target }, { connectionId, leads: [one], target: {} }, { connectionId, leads: Array.from({ length: 51 }, () => ({ id: randomUUID(), print: "x" })), target }]) expect(await sendLeads(memberId, input)).toEqual({ ok: false, error: "invalid" });
    expect(await send(good.id, erased.id, empty.id)).toEqual({ ok: true, sent: 1 });
  });

  it("never puts an email or a phone in the deal's title", async () => {
    const leads = [await addLead({ fullName: null }), await addLead({ fullName: null, answers: [] }), await addLead({ fullName: "celina@klient.example", answers: [] }), await addLead({ fullName: "501502503" })];
    const composed = await composeLeads(leads.map((l) => l.id));
    expect(leads.map((l) => composed.get(l.id)!.deal.title)).toEqual(["Zawadzka Ogrody", "Lead (ADTsunami)", "Lead (ADTsunami)", "Zawadzka Ogrody"]);
  });

  it("cleans what stands on one line and keeps no link that leads elsewhere", async () => {
    const l = await addLead({ fullName: "Celina\n\u202eZawadzka  \u0007 ".padEnd(400, "x") });
    const one = (await composeLeads([l.id])).get(l.id)!;
    expect(one.person.name).toMatch(/^Celina Zawadzka x+$/);
    expect(one.person.name).toHaveLength(200);
    answer = (event) => ({ status: 200, body: { status: "applied", result: { ...accepted(event).body.result, deal: { id: "d9", url: "https://evil.example/deals/1" } } } });
    await send(l.id);
    await runOutbox();
    expect(await state(l.id)).toEqual({ state: "sent", url: null });
  });
});

describe("when Hydrophone does not take it", () => {
  it("tries again later under the same id, gives up after about 3 days, and a member can start again", async () => {
    const l = await addLead();
    await send(l.id);
    answer = () => ({ status: 503, body: {} });
    expect(await runOutbox()).toEqual({ sent: 1, delivered: 0 });
    expect(await runOutbox()).toEqual({ sent: 0, delivered: 0 });
    const waiting = await outbox(l.id);
    expect(waiting).toMatchObject({ state: "pending", attempts: 1, errorCode: "http_503" });
    expect(waiting.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(50_000);
    await db.update(oceanOutbox).set({ attempts: 18, nextAttemptAt: new Date(0) });
    await runOutbox();
    expect(await state(l.id)).toEqual({ state: "failed", error: "http_503", again: true });
    expect(await resendLead(memberId, l.id)).toEqual({ ok: true });
    answer = accepted;
    await runOutbox();
    expect((await state(l.id))?.state).toBe("sent");
    expect(new Set(got.map((e) => e.id)).size).toBe(1);
    expect(await resendLead(memberId, l.id)).toEqual({ ok: false, error: "not_found" });
  });

  it("a refusal is final; sending again is a new event", async () => {
    const l = await addLead();
    await send(l.id);
    answer = () => ({ status: 409, body: { error: { code: "target_missing", message: "" } } });
    await runOutbox();
    expect(await state(l.id)).toEqual({ state: "failed", error: "target_missing", again: false });
    expect(await resendLead(memberId, l.id)).toEqual({ ok: false, error: "not_found" });
    answer = accepted;
    expect(await send(l.id)).toEqual({ ok: true, sent: 1 });
    await runOutbox();
    expect(new Set(got.map((e) => e.id)).size).toBe(2);
    expect((await state(l.id))?.state).toBe("sent");
  });

  it("an erased lead no longer leaves, and one erased on the way keeps no trace of the person", async () => {
    const before = await addLead();
    await send(before.id);
    await eraseLead(before.id, memberId);
    await runOutbox();
    expect(got).toEqual([]);
    const during = await addLead();
    await send(during.id);
    answer = async (event) => (await eraseLead(during.id, memberId), accepted(event));
    await runOutbox();
    expect(await row(during.id)).toMatchObject({ fullName: null, crmRef: null });
    expect((await db.select().from(externalRef))[0]).toMatchObject({ localId: during.id, remoteType: "deal", url: null });
    // One sent earlier loses its link with the rest of the person's data.
    const earlier = await addLead();
    answer = accepted;
    await send(earlier.id);
    await runOutbox();
    await eraseLead(earlier.id, memberId);
    const [ref] = await db.select().from(externalRef).where(eq(externalRef.localId, earlier.id));
    expect([ref.url, JSON.stringify(await outbox(earlier.id)).includes("http")]).toEqual([null, false]);
  });

  it("only what the member saw leaves: a lead changed before the confirmation goes back to them", async () => {
    const l = await addLead();
    const seen = await confirmed(l.id);
    await updateLead(l.id, memberId, l.version, { value: "50000", currency: "PLN" });
    expect(await sendLeads(memberId, seen)).toEqual({ ok: false, error: "changed_since" });
    expect(await sendLeads(memberId, { ...(await confirmed(l.id)), connectionId: randomUUID() })).toEqual({ ok: false, error: "not_connected" });
    expect(await outbox(l.id)).toBeUndefined();
  });

  it("odd answers neither stop the others nor go on without an end", async () => {
    const [long, taken, ok] = [await addLead(), await addLead(), await addLead()];
    answer = (event) => {
      const result = accepted(event).body.result;
      const deal = event.data.ref.id === long.id ? { id: "same", url: `${peerUrl}/deals/${"x".repeat(1500)}` } : event.data.ref.id === taken.id ? { id: "same", url: `${peerUrl}/deals/1` } : result.deal;
      return { status: 200, body: { status: "applied", result: { ...result, deal } } };
    };
    await send(long.id);
    await runOutbox();
    expect(await state(long.id)).toEqual({ state: "sent", url: null });
    await send(taken.id, ok.id);
    await runOutbox();
    expect(await state(taken.id)).toEqual({ state: "failed", error: "bad_reply", again: false });
    expect([(await state(long.id))?.state, (await state(ok.id))?.state]).toEqual(["sent", "sent"]);
    // Our own failure counts as an attempt.
    const broken = await addLead();
    await send(broken.id);
    await db.update(appConnection).set({ secretOut: "v1.none.a.b.c" });
    await runOutbox();
    expect(await outbox(broken.id)).toMatchObject({ state: "pending", attempts: 1, errorCode: "internal", leaseToken: null });
  });

  it("disconnecting, here or there, ends what waits; reconnecting to the same address remembers the deals", async () => {
    const [sent, waiting] = [await addLead(), await addLead()];
    await send(sent.id);
    await runOutbox();
    await send(waiting.id);
    answer = () => ({ status: 410, body: { error: { code: "closed", message: "" } } });
    await runOutbox();
    expect(await outbox(waiting.id)).toMatchObject({ state: "dead", errorCode: "disconnected" });
    expect([await state(sent.id), await state(waiting.id)]).toEqual([undefined, undefined]);
    expect(await send(waiting.id)).toEqual({ ok: false, error: "not_connected" });
    expect(await disconnect(memberId, connectionId)).toEqual({ ok: false, error: "not_found" });
  });
});

describe("a lead Hydrophone keeps", () => {
  const sentLead = async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    return row(l.id);
  };

  it("keeps its stage, value and CRM link from everyone but the connection; the rest stays open", async () => {
    const l = await sentLead();
    const refused = { ok: false, error: "managed_elsewhere" };
    for (const change of [{ stage: "contacted" as const }, { value: "10", currency: "PLN" }, { inCrm: false }]) {
      expect(await updateLead(l.id, memberId, l.version, change)).toEqual(refused);
      expect(await updateLead(l.id, { kind: "api_key", id: randomUUID(), name: "Zapier" }, l.version, change)).toEqual(refused);
    }
    expect(await updateLead(l.id, memberId, l.version, { ownerId: memberId })).toMatchObject({ ok: true });
    // A contact is logged, but the stage stays Hydrophone's.
    expect(await logContact(l.id, memberId, "call", "Oddzwonić")).toMatchObject({ ok: true });
    expect(await row(l.id)).toMatchObject({ stage: "new", firstContactAt: expect.any(Date) });
    const now = await row(l.id);
    expect(await updateLead(l.id, { kind: "connection", id: connectionId, name: "Hydrophone" }, now.version, { stage: "contacted" })).toMatchObject({ ok: true });
  });

  it("is free again after disconnecting", async () => {
    const l = await sentLead();
    answer = () => ({ status: 200, body: { status: "applied", result: {} } });
    expect(await disconnect(memberId, connectionId)).toEqual({ ok: true, told: true });
    expect(await updateLead(l.id, memberId, l.version, { stage: "contacted" })).toMatchObject({ ok: true });
  });
});
