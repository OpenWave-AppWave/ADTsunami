import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type EventData, FILE_PART_BYTES } from "@/lib/ocean/contract";

vi.hoisted(() => {
  process.env.OCEAN_TEST_HOSTS = "localhost";
  process.env.OCEAN_TEST_BASE_URL = "http://localhost:1";
});
// The worker's queue is not needed: the tests run the outbox themselves.
vi.mock("@/lib/jobs", () => ({ queueOceanEvents: async () => {} }));
const { adChange, appConnection, erasureRequest, externalRef, lead, leadEvent, leadRecording, oceanInbox, oceanOutbox } = await import("@/db/schema");
const { disconnect } = await import("@/lib/connect/connections");
const { eventRoute, fileRoute } = await import("@/lib/connect/events");
const { erasureNotices, resendErasure } = await import("@/lib/connect/erasure");
const { queueErasures } = await import("@/lib/connect/erasure-out");
const { enrolLead, leadEnrolments, previewEnrolment } = await import("@/lib/connect/enroll");
const { runOutbox } = await import("@/lib/connect/outbox");
const { recordingPart, recordingStates, sendRecording } = await import("@/lib/connect/recordings");
const { deleteRecording, recordingHash } = await import("@/lib/recordings");
const { composeLeads, printsOf, sendStates } = await import("@/lib/connect/records");
const { previewSend, resendLead, sendLeads } = await import("@/lib/connect/send");
const { applyStatus, saveStages } = await import("@/lib/connect/status");
const { db } = await import("@/lib/db");
const { eraseLead, logContact, updateLead } = await import("@/lib/leads");
const { newSecret, signedHeaders } = await import("@/lib/ocean/signature");
const { encryptSecret } = await import("@/lib/secrets");
const { createMember } = await import("@/lib/team");

const tag = randomBytes(4).toString("hex");
let memberId = "";
let server: Server;
let peerUrl = "";
let connectionId = "";
let secretIn = "";
type Event = { id: string; type: string; actor: { name: string } | null; data: Record<string, never> & { ref: { id: string }; person: object; deal: object; target: object } };
const got: Event[] = [];
let answer: (event: Event) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const accepted = (event: Event) => ({ status: 200, body: { status: "applied", result: event.type !== "record.send" ? ({} as never) : { person: { id: "p1", url: `${peerUrl}/people/p1` }, deal: { id: `d-${event.data.ref.id}`, url: `${peerUrl}/deals/1` }, created: { person: true, deal: true } } } });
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
/** Two minutes later: a sending that was on its way has ended. */
const settled = () => db.update(oceanOutbox).set({ notBefore: null });
const state = async (id: string) => (await sendStates([id])).get(id);
const row = async (id: string) => (await db.select().from(lead).where(eq(lead.id, id)))[0];
const outbox = async (id: string) => (await db.select().from(oceanOutbox).where(eq(oceanOutbox.subjectId, id)).orderBy(desc(oceanOutbox.occurredAt)))[0];
const pairUp = async (app: "hydrophone" | "mailocean" = "hydrophone", id = randomUUID()) => {
  connectionId = id;
  secretIn = newSecret();
  await db.insert(appConnection).values({ id, app, baseUrl: peerUrl, state: "active", secretOut: encryptSecret(newSecret(), `app_connection:${id}:secret_out`), secretIn: encryptSecret(secretIn, `app_connection:${id}:secret_in`), activatedAt: new Date() });
};
const clean = () => db.execute(sql`delete from app_connection; delete from ocean_inbox; delete from lead_event; delete from lead`);

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      if (!body) return void res.end();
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
    expect(JSON.stringify(await outbox(l.id))).not.toMatch(/Celina|celina|501 502/);
    expect(await runOutbox()).toEqual({ sent: 1, delivered: 1 });
    expect(got.at(-1)).toMatchObject({ id: (await outbox(l.id)).id, type: "record.send", actor: { name: "Bogna Opiekunka" }, data: { person: preview.leads[0].person, deal: preview.leads[0].deal, attribution: preview.leads[0].attribution, answers: preview.leads[0].answers, target } });
    expect(await state(l.id)).toEqual({ state: "sent", url: `${peerUrl}/deals/1`, deal: null });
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
    const leads = [await addLead({ fullName: null }), await addLead({ fullName: null, answers: [] }), await addLead({ fullName: "celina@klient.example", answers: [] }), await addLead({ fullName: "501502503" }), await addLead({ fullName: "Kontakt 501 502-503" })];
    const composed = await composeLeads(leads.map((l) => l.id));
    expect(leads.map((l) => composed.get(l.id)!.deal.title)).toEqual(["Zawadzka Ogrody", "Lead (ADTsunami)", "Lead (ADTsunami)", "Zawadzka Ogrody", "Zawadzka Ogrody"]);
  });

  it("cleans what stands on one line and keeps no link that leads elsewhere", async () => {
    const l = await addLead({ fullName: "Celina\n\u202eZawadzka  \u0007 ".padEnd(400, "x") });
    const one = (await composeLeads([l.id])).get(l.id)!;
    expect(one.person.name).toMatch(/^Celina Zawadzka x+$/);
    expect(one.person.name).toHaveLength(200);
    answer = (event) => ({ status: 200, body: { status: "applied", result: { ...accepted(event).body.result, deal: { id: "d9", url: "https://evil.example/deals/1" } } } });
    await send(l.id);
    await runOutbox();
    expect(await state(l.id)).toEqual({ state: "sent", url: null, deal: null });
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
    await settled();
    await runOutbox();
    expect(got.map((e) => e.type)).toEqual(["record.erased"]);
    const during = await addLead();
    await send(during.id);
    answer = async (event) => (event.type === "record.send" && (await eraseLead(during.id, memberId)), accepted(event));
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
    expect(await state(long.id)).toEqual({ state: "sent", url: null, deal: null });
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

describe("a deal's stage and value from Hydrophone", () => {
  const T0 = Date.parse("2026-12-20T10:00:00Z");
  const status = (leadId: string, extra: object = {}, id = randomUUID()) => {
    const data = { ref: { type: "lead", id: leadId }, deal: { id: `d-${leadId}`, url: `${peerUrl}/deals/2` }, stage: { id: "s-talks", name: "Talks" }, state: "open", amountMinor: null, currency: null, changedAt: new Date(T0).toISOString(), ...extra };
    const body = JSON.stringify({ id, type: "record.status", version: 1, occurredAt: new Date().toISOString(), origin: "hydrophone", actor: null, data });
    return new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { ...signedHeaders(secretIn, id, body), "ocean-connection": connectionId, "x-forwarded-for": randomUUID() }, body });
  };
  const tell = async (...input: Parameters<typeof status>) => {
    const response = await eventRoute(status(...input));
    return { status: response.status, body: await response.json() };
  };
  const applied = { status: 200, body: { status: "applied", result: {} } };
  const at = (minutes: number) => ({ changedAt: new Date(T0 + minutes * 60_000).toISOString() });
  const sentLead = async (extra = {}) => {
    const l = await addLead(extra);
    await send(l.id);
    await runOutbox();
    return l.id;
  };

  it("moves the lead by the matched stages, with value, author and link; an unmatched stage only shows its name", async () => {
    expect(await saveStages(memberId, connectionId, { "s-talks": "contacted", "s-met": "meeting_booked" })).toEqual({ ok: true });
    for (const wrong of [{ "s-talks": "won" }, { "": "new" }, "x"]) expect(await saveStages(memberId, connectionId, wrong)).toEqual({ ok: false, error: "invalid" });
    const id = await sentLead();
    expect(await tell(id, { amountMinor: 1050000, currency: "PLN" })).toEqual(applied);
    expect(await row(id)).toMatchObject({ stage: "contacted", value: "10500.00", currency: "PLN", crmRef: `${peerUrl}/deals/2` });
    expect((await db.select().from(leadEvent).where(eq(leadEvent.leadId, id))).filter((e) => e.type === "stage")).toMatchObject([{ actorId: null, originName: "Hydrophone", fromValue: "new", toValue: "contacted" }]);
    expect(await tell(id, { stage: { id: "constructor", name: "Something\u202e\nnew" }, ...at(1) })).toEqual(applied);
    // The deal has no value any more, and neither has the lead.
    expect(await row(id)).toMatchObject({ stage: "contacted", value: null, currency: null });
    expect(await state(id)).toMatchObject({ deal: { stage: "Something new", state: "open", problem: null } });
    await tell(id, { stage: { id: "s-met", name: "Met" }, ...at(2) });
    expect(await row(id)).toMatchObject({ stage: "meeting_booked", meetingAt: null, meetingBookedAt: expect.any(Date) });
    // Sending another lead keeps the matches.
    await sentLead();
    expect((await db.select().from(appConnection))[0].settings).toEqual({ target, stages: { "s-talks": "contacted", "s-met": "meeting_booked" } });
  });

  it("won brings the value, lost and open again are followed too", async () => {
    const id = await sentLead();
    await tell(id, { state: "won", amountMinor: 250000, currency: "PLN" });
    expect(await row(id)).toMatchObject({ stage: "won", value: "2500.00", wonAt: expect.any(Date) });
    await tell(id, { ...at(1) });
    expect((await row(id)).stage).toBe("qualified");
    await tell(id, { state: "lost", ...at(2) });
    expect((await row(id)).stage).toBe("lost");
  });

  it("does not count a client without a value, and says why", async () => {
    const id = await sentLead();
    expect(await tell(id, { state: "won" })).toEqual(applied);
    expect((await row(id)).stage).toBe("new");
    expect(await state(id)).toMatchObject({ deal: { state: "won", problem: "value" } });
    // Kuwaiti dinars have three decimals, more than a lead's value keeps.
    await tell(id, { state: "won", amountMinor: 1234567, currency: "KWD", ...at(1) });
    expect((await row(id)).stage).toBe("new");
    await tell(id, { state: "won", amountMinor: 0, currency: "PLN", ...at(2) });
    expect(await row(id)).toMatchObject({ stage: "won", value: "0.00" });
    // A value the lead had before is not what the client paid.
    const worth = await sentLead({ value: "5000.00", currency: "PLN" });
    await tell(worth, { state: "won" });
    expect(await row(worth)).toMatchObject({ stage: "new", value: "5000.00" });
    expect(await state(worth)).toMatchObject({ deal: { problem: "value" } });
  });

  it("applies each event once whatever it says, and never goes back to an older state", async () => {
    const id = await sentLead();
    const event = randomUUID();
    await tell(id, { state: "won", amountMinor: 100, currency: "PLN", ...at(5) }, event);
    expect(await tell(id, { state: "lost", ...at(9) }, event)).toEqual({ status: 200, body: { status: "duplicate", result: {} } });
    expect(await tell(id, { state: "lost", ...at(4) })).toEqual(applied);
    expect((await row(id)).stage).toBe("won");
  });

  it("concerns only leads we sent, and only their own deal; a lost answer to the sending does not matter", async () => {
    const never = await addLead();
    const missing = { status: 404, body: { error: { code: "not_found", message: "not_found" } } };
    expect(await tell(never.id)).toEqual(missing);
    expect(await tell(randomUUID())).toEqual(missing);
    expect(await tell(never.id, { ref: { type: "deal", id: never.id } })).toEqual(missing);
    const [one, two] = [await sentLead(), await sentLead()];
    expect(await tell(two, { deal: { id: `d-${one}`, url: `${peerUrl}/deals/1` } })).toEqual(missing);
    // A second deal of the same lead would pull it both ways.
    expect(await tell(one, { deal: { id: "another", url: `${peerUrl}/deals/9` } })).toEqual(missing);
    const lost = await addLead();
    await send(lost.id);
    expect(await tell(lost.id)).toEqual(missing);
    const good = answer;
    answer = () => ({ status: 503, body: {} });
    await runOutbox();
    answer = good;
    await db.update(oceanOutbox).set({ nextAttemptAt: new Date(0) }).where(eq(oceanOutbox.subjectId, lost.id));
    expect(await tell(lost.id, { state: "won", amountMinor: 100, currency: "PLN" })).toEqual(applied);
    expect([(await row(lost.id)).stage, (await state(lost.id))?.state]).toEqual(["won", "sent"]);
    await runOutbox();
    expect((await row(lost.id)).stage).toBe("won");
    expect((await db.select().from(oceanInbox)).some((e) => JSON.stringify(e).includes("Talks"))).toBe(false);
  });

  it("an erased lead follows the stage, but gets no link back", async () => {
    const id = await sentLead();
    await eraseLead(id, memberId);
    expect(await tell(id, { state: "won", amountMinor: 100, currency: "PLN" })).toEqual(applied);
    expect(await row(id)).toMatchObject({ stage: "won", crmRef: null, fullName: null });
    expect((await db.select().from(externalRef))[0]).toMatchObject({ url: null, status: null });
  });

  it("nothing arrives after a disconnect, and connecting again brings the present state over what was changed here", async () => {
    const id = await sentLead();
    await tell(id, { state: "won", amountMinor: 100, currency: "PLN" });
    // Its signature was checked before the apps were disconnected.
    const from = { id: connectionId, baseUrl: peerUrl };
    const good = answer;
    answer = () => ({ status: 200, body: { status: "applied", result: {} } });
    await disconnect(memberId, connectionId);
    answer = good;
    const late = { ref: { type: "lead", id }, deal: { id: `d-${id}`, url: `${peerUrl}/deals/2` }, stage: { id: "x", name: "X" }, state: "lost", amountMinor: null, currency: null, ...at(3) } as const;
    expect(await applyStatus(from, randomUUID(), late)).toMatchObject({ ok: false, status: 409, code: "closed" });
    const now = await row(id);
    expect(now.stage).toBe("won");
    expect(await updateLead(id, memberId, now.version, { stage: "lost" })).toMatchObject({ ok: true });
    const before = connectionId;
    await pairUp();
    await db.update(externalRef).set({ connectionId }).where(eq(externalRef.connectionId, before));
    expect(await tell(id, { state: "won", amountMinor: 100, currency: "PLN" })).toEqual(applied);
    expect((await row(id)).stage).toBe("won");
  });

  it("two events at once end in the newer state", async () => {
    const id = await sentLead();
    await Promise.all([tell(id, { state: "lost", ...at(1) }), tell(id, { state: "won", amountMinor: 100, currency: "PLN", ...at(2) }), tell(id, { state: "lost", ...at(1) })]);
    expect((await row(id)).stage).toBe("won");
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

describe("adding a lead to a campaign in MailOcean", () => {
  const campaigns = [{ id: "c1", name: "Zimowa oferta", state: "active" as const }, { id: "c2", name: "Druga", state: "draft" as const }];
  const mailocean = (outcome: { status: number; body: unknown }) => (event: Event) => (event.type === "options.get" ? { status: 200, body: { status: "applied", result: { kind: "campaigns", accepts: true, campaigns } } } : outcome);
  const contact = { id: "k1", url: "" };
  const enrolled = (extra = {}) => ({ status: 200, body: { status: "applied", result: { contact: { ...contact, url: `${peerUrl}/contacts/k1` }, outcome: "enrolled", campaignState: "active", ...extra } } });
  const consents = [{ key: "marketing", checked: true }, { key: "partners", checked: false }];
  const confirm = async (leadId: string, campaign = campaigns[0]) => {
    const preview = await previewEnrolment(leadId);
    if (!preview.ok) throw new Error(preview.error);
    return { preview, input: { leadId, connectionId: preview.connectionId, print: preview.print, campaign, basis: true as const } };
  };
  beforeEach(async () => {
    await pairUp("mailocean");
    answer = mailocean(enrolled());
  });

  it("sends exactly what the member saw, with the state they saw, their name and their statement", async () => {
    const l = await addLead({ consents });
    const { preview, input } = await confirm(l.id);
    expect(preview).toMatchObject({ accepts: true, campaigns, person: { name: "Celina Zawadzka", email: "celina@klient.example", company: "Zawadzka Ogrody" }, consents: consents.map(({ key, checked }) => ({ text: key, checked })) });
    expect(await enrolLead(memberId, input)).toEqual({ ok: true });
    expect(await enrolLead(memberId, input)).toEqual({ ok: false, error: "already_sending" });
    expect(JSON.stringify(await outbox(l.id))).not.toMatch(/Celina|celina|501 502|marketing/);
    expect(await runOutbox()).toEqual({ sent: 1, delivered: 1 });
    const [event] = got.filter((e) => e.type === "campaign.enroll");
    expect(event).toMatchObject({ actor: { name: "Bogna Opiekunka" }, data: { ref: { type: "lead", id: l.id }, person: preview.person, consents, campaignId: "c1", expectedState: "active", basis: { confirmed: true, confirmedAt: expect.any(String) } } });
    expect(await leadEnrolments(l.id)).toMatchObject([{ campaign: "Zimowa oferta", by: "Bogna Opiekunka", state: "enrolled", error: null, url: `${peerUrl}/contacts/k1` }]);
    expect((await db.select().from(leadEvent).where(eq(leadEvent.leadId, l.id)))).toMatchObject([{ type: "sent", actorId: memberId, toValue: "mailocean", body: "Zimowa oferta" }]);
    // MailOcean does not keep the lead's stage.
    expect(await updateLead(l.id, memberId, l.version, { stage: "contacted" })).toMatchObject({ ok: true });
  });

  it("shows a consent as the person read it on their own form, sends Meta's key, and asks again when the text is another", async () => {
    const key = "zgadzam_sie_na_e_maile";
    /** A form made here whose consent has this text. */
    const formWith = async (text: string) => {
      const formId = String(Math.floor(1e15 + Math.random() * 8e15));
      const [change] = await db
        .insert(adChange)
        .values({ connectionId: randomUUID(), source: "native", adAccountId: "1001", objectType: "form", objectId: `form:${randomUUID()}`, objectName: "F", field: "create", before: "", after: JSON.stringify({ custom_disclaimer: JSON.stringify({ checkboxes: [{ key, text }] }), questions: "[]" }), requestedBy: memberId, idempotencyKey: randomUUID() })
        .returning({ id: adChange.id });
      await db.update(adChange).set({ state: "applied", appliedAt: new Date(), readBack: formId }).where(eq(adChange.id, change.id));
      return formId;
    };
    const text = `Zgadzam się na e-maile o ofertach.\n${"Bardzo długa klauzula. ".repeat(20)}Koniec.`;
    const [formId, consents] = [await formWith(text), [{ key, checked: true }, { key: "partners", checked: false }]];
    const [l, other] = [await addLead({ formId, consents }), await addLead({ formId, consents })];
    // A copy corrected later has the same key and another text: the older leads keep theirs.
    const copyId = await formWith("Zgadzam się na e-maile partnerów.");
    const { preview, input } = await confirm(l.id);
    expect(preview.consents).toEqual([{ text, checked: true }, { text: "partners", checked: false }]);
    expect((await confirm((await addLead({ formId: copyId, consents })).id)).preview.consents[0].text).toBe("Zgadzam się na e-maile partnerów.");

    expect(await enrolLead(memberId, input)).toEqual({ ok: true });
    await runOutbox();
    const [event] = got.filter((e) => e.type === "campaign.enroll");
    expect(event.data.consents).toEqual(consents);
    expect(JSON.stringify(event)).not.toContain("klauzula");

    // The same keys and ticks under another text: what was confirmed no longer holds, before and after it is queued.
    const seen = await confirm(other.id);
    await db.update(lead).set({ formId: copyId }).where(eq(lead.id, other.id));
    expect(await enrolLead(memberId, seen.input)).toEqual({ ok: false, error: "changed_since" });
    expect(await enrolLead(memberId, (await confirm(other.id)).input)).toEqual({ ok: true });
    await db.update(lead).set({ formId }).where(eq(lead.id, other.id));
    await runOutbox();
    expect(await outbox(other.id)).toMatchObject({ errorCode: "changed_since" });
  });

  it("sends nothing without the statement, an email, the same data or the same connection", async () => {
    const l = await addLead();
    const { input } = await confirm(l.id);
    for (const wrong of [{ basis: false }, { basis: undefined }, { campaign: { ...campaigns[0], state: "running" } }, { leadId: "x" }]) expect(await enrolLead(memberId, { ...input, ...wrong })).toEqual({ ok: false, error: "invalid" });
    expect(await enrolLead(memberId, { ...input, connectionId: randomUUID() })).toEqual({ ok: false, error: "not_connected" });
    const [hydro] = await db.select().from(appConnection).where(eq(appConnection.app, "hydrophone"));
    expect(await enrolLead(memberId, { ...input, connectionId: hydro.id })).toEqual({ ok: false, error: "not_connected" });
    await db.update(lead).set({ email: "inny@klient.example" }).where(eq(lead.id, l.id));
    expect(await enrolLead(memberId, input)).toEqual({ ok: false, error: "changed_since" });
    await db.update(lead).set({ email: null }).where(eq(lead.id, l.id));
    expect([await enrolLead(memberId, input), await previewEnrolment(l.id)]).toEqual([{ ok: false, error: "no_email" }, { ok: false, error: "no_email" }]);
    expect(await outbox(l.id)).toBeUndefined();
  });

  it("keeps a refusal's reason; a new try is a new event with a new statement", async () => {
    const l = await addLead();
    answer = mailocean({ status: 409, body: { error: { code: "campaign_state_changed", message: "" } } });
    const { input } = await confirm(l.id);
    await enrolLead(memberId, input);
    await runOutbox();
    expect(await leadEnrolments(l.id)).toMatchObject([{ state: "failed", error: "campaign_state_changed" }]);
    answer = mailocean(enrolled({ outcome: "already_enrolled" }));
    await enrolLead(memberId, input);
    await runOutbox();
    expect(await leadEnrolments(l.id)).toMatchObject([{ state: "already_enrolled", error: null }]);
    expect(new Set(got.filter((e) => e.type === "campaign.enroll").map((e) => e.id)).size).toBe(2);
  });

  it("goes on with the state the member saw after errors; when they do not end, or the consents change, it takes a new statement", async () => {
    const [l, changed] = [await addLead(), await addLead()];
    answer = mailocean({ status: 503, body: {} });
    for (const x of [l, changed]) await enrolLead(memberId, (await confirm(x.id)).input);
    await runOutbox();
    await db.update(lead).set({ consents: [{ key: "marketing", checked: false }] }).where(eq(lead.id, changed.id));
    await db.update(oceanOutbox).set({ attempts: 18, nextAttemptAt: new Date(0) });
    await runOutbox();
    const sent = got.filter((e) => e.type === "campaign.enroll" && e.data.ref.id === l.id);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(got.filter((e) => e.type === "campaign.enroll" && e.data.ref.id === changed.id)).toHaveLength(1);
    expect(await leadEnrolments(l.id)).toMatchObject([{ state: "failed", error: "http_503" }]);
    expect(await leadEnrolments(changed.id)).toMatchObject([{ state: "failed", error: "changed_since" }]);
    // "Try again" is only for Hydrophone.
    expect(await resendLead(memberId, l.id)).toEqual({ ok: false, error: "not_found" });
  });

  it("two leads of one person share the contact; an erased lead leaves neither its person nor a link", async () => {
    const [one, two, gone] = [await addLead(), await addLead(), await addLead()];
    for (const l of [one, two]) await enrolLead(memberId, (await confirm(l.id)).input);
    await enrolLead(memberId, (await confirm(gone.id)).input);
    await eraseLead(gone.id, memberId);
    await runOutbox();
    expect([...(await leadEnrolments(one.id)), ...(await leadEnrolments(two.id))].map((e) => [e.state, e.url])).toEqual([["enrolled", `${peerUrl}/contacts/k1`], ["enrolled", `${peerUrl}/contacts/k1`]]);
    expect(got.filter((e) => e.type === "campaign.enroll")).toHaveLength(2);
    expect(await leadEnrolments(gone.id)).toEqual([]);
    expect(await db.select({ type: oceanOutbox.type, code: oceanOutbox.errorCode }).from(oceanOutbox).where(eq(oceanOutbox.subjectId, gone.id)).orderBy(oceanOutbox.type)).toMatchObject([{ type: "campaign.enroll", code: "erased" }, { type: "record.erased" }]);
  });
});

describe("a person erased in one of the apps", () => {
  const ok = { status: 200, body: { status: "applied", result: {} } };
  /** Hydrophone keeps the deal and the person; MailOcean the contact. */
  const both = (event: Event) =>
    event.type === "record.erased" ? ok : event.type === "options.get" ? { status: 200, body: { status: "applied", result: { kind: "campaigns", accepts: true, campaigns: [{ id: "c1", name: "Zima", state: "active" }] } } } : event.type === "campaign.enroll" ? { status: 200, body: { status: "applied", result: { contact: { id: "k1", url: `${peerUrl}/contacts/k1` }, outcome: "enrolled", campaignState: "active" } } } : accepted(event);
  const enrol = async (leadId: string) => {
    const preview = await previewEnrolment(leadId);
    if (!preview.ok) throw new Error(preview.error);
    expect(await enrolLead(memberId, { leadId, connectionId: preview.connectionId, print: preview.print, campaign: { id: "c1", name: "Zima", state: "active" }, basis: true })).toEqual({ ok: true });
  };
  const tellErased = async (data: { scope: string; ref: { type: string; id: string }; peer: { type: string; id: string } | null }, app: "hydrophone" | "mailocean" = "hydrophone", id = randomUUID()) => {
    const body = JSON.stringify({ id, type: "record.erased", version: 1, occurredAt: new Date().toISOString(), origin: app, actor: null, data });
    const response = await eventRoute(new Request("http://localhost/api/v1/connections/events", { method: "POST", headers: { ...signedHeaders(secretIn, id, body), "ocean-connection": connectionId, "x-forwarded-for": randomUUID() }, body }));
    return { status: response.status, body: await response.json() };
  };
  const told = () => got.filter((e) => e.type === "record.erased").map((e) => (e as unknown as { data: { peer: { type: string } | null } }).data);
  beforeEach(() => {
    answer = both;
  });

  it("here: each app that got the lead is told by ids, the others are not", async () => {
    const [sent, never] = [await addLead(), await addLead()];
    await send(sent.id);
    await runOutbox();
    await pairUp("mailocean");
    await eraseLead(never.id, memberId);
    await enrol(sent.id);
    await runOutbox();
    await eraseLead(sent.id, memberId);
    expect((await erasureNotices(sent.id)).map((n) => [n.app, n.state])).toEqual([["hydrophone", "sending"], ["mailocean", "sending"]]);
    await runOutbox();
    expect(told().sort((a, b) => (a.peer?.type ?? "").localeCompare(b.peer?.type ?? ""))).toEqual([
      { scope: "person", ref: { type: "lead", id: sent.id }, peer: { type: "contact", id: "k1" } },
      { scope: "person", ref: { type: "lead", id: sent.id }, peer: { type: "person", id: "p1" } },
    ]);
    expect((await erasureNotices(sent.id)).map((n) => n.state)).toEqual(["told", "told"]);
    expect(await erasureNotices(never.id)).toEqual([]);
  });

  it("here, while a sending waits: nothing about the person leaves any more, and the erasure does not wait for it", async () => {
    const l = await addLead();
    await send(l.id);
    answer = () => ({ status: 503, body: {} });
    await runOutbox();
    answer = both;
    got.length = 0;
    await eraseLead(l.id, memberId);
    await runOutbox();
    // Hydrophone may still be working on the first attempt, although its answer did not come: the notice comes after it.
    expect(got).toEqual([]);
    const [{ notBefore }] = await db.select().from(oceanOutbox).where(eq(oceanOutbox.type, "record.erased"));
    expect(notBefore!.getTime() - Date.now()).toBeGreaterThan(110_000);
    await settled();
    await runOutbox();
    expect(got.map((e) => e.type)).toEqual(["record.erased"]);
    await db.update(oceanOutbox).set({ nextAttemptAt: new Date(0) });
    await runOutbox();
    expect(got).toHaveLength(1);
  });

  it("here, with the other app gone: a member can tell it again, and connecting again does it too", async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    answer = (event) => (event.type === "record.erased" ? { status: 503, body: {} } : ok);
    await eraseLead(l.id, memberId);
    await db.update(oceanOutbox).set({ attempts: 18 }).where(eq(oceanOutbox.type, "record.erased"));
    await runOutbox();
    expect((await erasureNotices(l.id)).map((n) => n.state)).toEqual(["failed"]);
    expect(await resendErasure(memberId, l.id)).toEqual({ ok: true });
    await disconnect(memberId, connectionId);
    expect(await resendErasure(memberId, l.id)).toEqual({ ok: false, error: "not_connected" });
    got.length = 0;
    answer = both;
    await pairUp();
    // The worker looks every minute.
    expect([await queueErasures(), await queueErasures()]).toEqual([1, 0]);
    await runOutbox();
    expect(told()).toEqual([{ scope: "person", ref: { type: "lead", id: l.id }, peer: { type: "person", id: "p1" } }]);
  });

  it("here, with one of two apps disconnected: only that one is told later; the same app elsewhere is another one", async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    const hydro = connectionId;
    await pairUp("mailocean");
    await enrol(l.id);
    await runOutbox();
    await disconnect(memberId, hydro);
    await eraseLead(l.id, memberId);
    await runOutbox();
    expect(told().map((t) => t.peer?.type)).toEqual(["contact"]);
    await pairUp();
    await db.update(appConnection).set({ baseUrl: "http://localhost:2" }).where(eq(appConnection.id, connectionId));
    expect(await queueErasures()).toBe(0);
    await db.update(appConnection).set({ baseUrl: peerUrl }).where(eq(appConnection.id, connectionId));
    expect(await queueErasures()).toBe(1);
    await runOutbox();
    expect(told().map((t) => t.peer?.type)).toEqual(["contact", "person"]);
  });

  it("here, at the moment of the first attempt: the app is told although no attempt was counted yet", async () => {
    const l = await addLead();
    await send(l.id);
    await eraseLead(l.id, memberId);
    expect((await erasureNotices(l.id)).map((n) => n.state)).toEqual(["sending"]);
  });

  it("only Hydrophone can say that a deal is gone", async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    await pairUp("mailocean");
    await enrol(l.id);
    await runOutbox();
    const before = await row(l.id);
    expect(await tellErased({ scope: "deal", ref: { type: "deal", id: `d-${l.id}` }, peer: { type: "lead", id: l.id } }, "mailocean")).toEqual(ok);
    expect(await row(l.id)).toEqual(before);
    expect((await state(l.id))?.state).toBe("sent");
  });

  it("a deal deleted there before our answer came back stays deleted when the answer does", async () => {
    const l = await addLead();
    await send(l.id);
    answer = () => ({ status: 503, body: {} });
    await runOutbox();
    answer = both;
    expect(await tellErased({ scope: "deal", ref: { type: "deal", id: `d-${l.id}` }, peer: { type: "lead", id: l.id } })).toEqual(ok);
    await db.update(oceanOutbox).set({ nextAttemptAt: new Date(0) });
    await runOutbox();
    expect(await state(l.id)).toEqual({ state: "deal_deleted" });
    expect(await row(l.id)).toMatchObject({ inCrm: false, crmRef: null });
    expect((await db.select().from(externalRef))[0].url).toBeNull();
    // A person deleted there, whom we only hear of from its answer, is the same: told once, not asked again and again.
    const other = await addLead();
    answer = (event) => (event.type === "record.send" ? { status: 409, body: { error: { code: "erased_here", message: "" } } } : ok);
    await send(other.id);
    await runOutbox();
    expect(await state(other.id)).toMatchObject({ state: "failed", error: "erased_here" });
    // The connection itself is fine.
    expect((await db.select().from(appConnection))[0]).toMatchObject({ lastError: null, lastSuccessAt: expect.any(Date) });
    expect(await send(other.id)).toEqual({ ok: false, error: "nothing_to_send" });
  });

  /** The leads this app said it erased the person of, and when. */
  const traces = () => db.select({ leadId: externalRef.localId, erasedAt: externalRef.erasedAt }).from(externalRef).where(eq(externalRef.remoteType, "erased")).orderBy(externalRef.localId);
  /** What Hydrophone says about its person p1, sent as this lead. */
  const p1 = (leadId: string) => ({ scope: "person", ref: { type: "person", id: "p1" }, peer: { type: "lead", id: leadId } });
  const at = async () => (await traces())[0].erasedAt!.toISOString();
  const deals = (event: Event) => (event.type === "options.get" ? { status: 200, body: { status: "applied", result: { kind: "deals", pipelines: [], members: [] } } } : both(event));
  const previewed = async (...ids: string[]) => {
    const preview = await previewSend(ids);
    if (!preview.ok) throw new Error(preview.error);
    return preview;
  };
  const sentOf = (type: string, leadId: string) => got.filter((e) => e.type === type && e.data.ref.id === leadId);

  it("there: each of their leads keeps the trace and nothing else, and an erasure here does not go back to that app", async () => {
    const [one, two, other] = [await addLead(), await addLead(), await addLead({ email: "inna@klient.example", phone: "+48 601 602 603" })];
    for (const l of [one, two]) await send(l.id);
    await runOutbox();
    const event = randomUUID();
    expect(await tellErased(p1(other.id), "hydrophone", event)).toEqual(ok);
    expect((await tellErased(p1(other.id), "hydrophone", event)).body.status).toBe("duplicate");
    // Both leads of the person, and not one they never got.
    const first = await traces();
    expect(first.map((r) => r.leadId)).toEqual([one.id, two.id].sort());
    expect(first.every((r) => r.erasedAt instanceof Date)).toBe(true);
    // Told again in another event: the first time stays.
    expect(await tellErased(p1(one.id))).toEqual(ok);
    expect(await traces()).toEqual(first);
    // Nobody is asked, and the leads stay.
    expect(await db.select().from(erasureRequest)).toEqual([]);
    expect([(await row(one.id)).fullName, (await row(two.id)).fullName]).toEqual(["Celina Zawadzka", "Celina Zawadzka"]);
    // It is about that app alone: MailOcean takes the person, and hears of the erasure here.
    await pairUp("mailocean");
    await enrol(two.id);
    await runOutbox();
    for (const l of [one, two]) await eraseLead(l.id, memberId);
    await runOutbox();
    expect(told()).toEqual([{ scope: "person", ref: { type: "lead", id: two.id }, peer: { type: "contact", id: "k1" } }]);
    expect(await queueErasures()).toBe(0);
  });

  it("there, before 034: the request a member was asked then counts like a trace", async () => {
    const [l, untold] = [await addLead(), await addLead({ email: "inna@klient.example", phone: null })];
    for (const x of [l, untold]) await send(x.id);
    await runOutbox();
    await db.insert(erasureRequest).values({ app: "hydrophone", baseUrl: peerUrl, leadId: l.id });
    for (const x of [l, untold]) await eraseLead(x.id, memberId);
    await runOutbox();
    expect(told()).toMatchObject([{ ref: { id: untold.id } }]);
    expect((await traces()).map((r) => r.leadId)).toEqual([l.id]);
  });

  it("there: the lead it had does not go again, nor do its recordings", async () => {
    answer = deals;
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    const [r] = await db.insert(leadRecording).values({ leadId: l.id, fileName: "a.mp3", mime: "audio/mpeg", sizeBytes: 1, status: "done" }).returning();
    await tellErased(p1(l.id));
    expect((await previewed(l.id)).leads).toEqual([]);
    expect((await previewed(l.id)).left).toEqual([{ id: l.id, name: "Celina Zawadzka", reason: "person_deleted", erasedThere: await at() }]);
    const input = await confirmed(l.id);
    // Whatever a request says: Hydrophone would only refuse.
    for (const erasedThere of [null, await at()]) expect(await sendLeads(memberId, { ...input, leads: [{ ...input.leads[0], erasedThere }] })).toEqual({ ok: false, error: "erased_here" });
    expect(await sendRecording(memberId, r.id)).toEqual({ ok: false, error: "person_erased" });
    await db.insert(oceanOutbox).values({ connectionId, type: "recording.send", subjectType: "recording", subjectId: r.id, params: { leadId: l.id }, nextAttemptAt: new Date(0) });
    got.length = 0;
    await runOutbox();
    expect(got).toEqual([]);
    expect((await recordingStates([r.id])).get(r.id)).toEqual({ state: "failed", error: "person_erased", forGood: true });
  });

  it("there: another lead of that person goes only when a member saw it and chose to send it", async () => {
    answer = deals;
    const first = await addLead();
    await send(first.id);
    await runOutbox();
    // The same email with signs nobody sees, or the same phone written in another way; and somebody else.
    const [byEmail, byPhone, stranger] = [await addLead({ email: " \u200bCELINA@klient.exam\u00adple\ufeff", phone: null }), await addLead({ email: null, phone: "501-502-503" }), await addLead({ email: "inna@klient.example", phone: null })];
    await tellErased(p1(first.id));
    const preview = await previewed(byEmail.id, byPhone.id, stranger.id);
    expect(preview.left).toEqual([]);
    expect(Object.fromEntries(preview.leads.map((l) => [l.ref.id, l.erasedThere]))).toEqual({ [byEmail.id]: await at(), [byPhone.id]: await at(), [stranger.id]: null });
    // Without the choice, or with an erasure other than the one they saw, nothing goes at all.
    const input = await confirmed(byEmail.id, stranger.id);
    for (const erasedThere of [undefined, null, "2026-12-01T00:00:00.000Z"]) expect(await sendLeads(memberId, { ...input, leads: [{ ...input.leads[0], erasedThere }, input.leads[1]] })).toEqual({ ok: false, error: "erased_there" });
    expect(await outbox(byEmail.id)).toBeUndefined();
    expect(await sendLeads(memberId, { ...input, leads: [{ ...input.leads[0], erasedThere: await at() }, input.leads[1]] })).toEqual({ ok: true, sent: 2 });
    await runOutbox();
    expect([byEmail, byPhone, stranger].map((l) => sentOf("record.send", l.id).length)).toEqual([1, 0, 1]);
    // It has the person again, by a member's choice: it hears when they are erased here.
    await eraseLead(byEmail.id, memberId);
    await eraseLead(first.id, memberId);
    await runOutbox();
    expect(told().map((t) => (t as unknown as { ref: { id: string } }).ref.id)).toEqual([byEmail.id]);
  });

  it("there, while leads wait to be sent: none of them leaves without a new look, also not by trying again", async () => {
    answer = deals;
    const [known, waiting, dead] = [await addLead(), await addLead(), await addLead()];
    await send(known.id);
    await runOutbox();
    for (const l of [waiting, dead]) await send(l.id);
    await db.update(oceanOutbox).set({ state: "dead", errorCode: "http_503" }).where(eq(oceanOutbox.subjectId, dead.id));
    expect(await tellErased(p1(known.id))).toEqual(ok);
    got.length = 0;
    await runOutbox();
    expect(await state(waiting.id)).toEqual({ state: "failed", error: "erased_there", again: false });
    expect(await resendLead(memberId, dead.id)).toEqual({ ok: false, error: "erased_there" });
    expect(await state(dead.id)).toEqual({ state: "failed", error: "erased_there", again: false });
    await runOutbox();
    expect(got).toEqual([]);
    expect((await previewed(dead.id)).leads.map((l) => l.erasedThere)).toEqual([await at()]);
  });

  it("there, in MailOcean: the lead it had is refused, another one of that person takes the member's choice", async () => {
    await pairUp("mailocean");
    const l = await addLead();
    await enrol(l.id);
    await runOutbox();
    const later = await addLead();
    const waiting = await addLead();
    await enrol(waiting.id);
    expect(await tellErased({ scope: "person", ref: { type: "contact", id: "k1" }, peer: { type: "lead", id: l.id } }, "mailocean")).toEqual(ok);
    expect((await db.select().from(externalRef).where(eq(externalRef.remoteId, "k1")))[0]).toMatchObject({ url: null, erasedAt: expect.any(Date) });
    await runOutbox();
    expect(sentOf("campaign.enroll", waiting.id)).toEqual([]);
    expect(await leadEnrolments(waiting.id)).toMatchObject([{ state: "failed", error: "erased_there" }]);
    const look = async (leadId: string) => {
      const preview = await previewEnrolment(leadId);
      if (!preview.ok) throw new Error(preview.error);
      return { seen: preview.erasedThere, input: { leadId, connectionId: preview.connectionId, print: preview.print, campaign: { id: "c1", name: "Zima", state: "active" as const }, basis: true as const } };
    };
    const [own, other] = [await look(l.id), await look(later.id)];
    expect([own.seen, other.seen]).toEqual([{ at: await at(), never: true }, { at: await at(), never: false }]);
    expect(await enrolLead(memberId, { ...own.input, erasedThere: await at() })).toEqual({ ok: false, error: "erased_here" });
    expect(await enrolLead(memberId, other.input)).toEqual({ ok: false, error: "erased_there" });
    expect(await enrolLead(memberId, { ...other.input, erasedThere: await at() })).toEqual({ ok: true });
    await runOutbox();
    expect(sentOf("campaign.enroll", later.id)).toHaveLength(1);
  });

  it("a deal deleted there gives the lead its stage back; Hydrophone does not take it again", async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    expect(await tellErased({ scope: "deal", ref: { type: "deal", id: `d-${l.id}` }, peer: { type: "lead", id: l.id } })).toEqual(ok);
    expect(await traces()).toEqual([]);
    expect(await state(l.id)).toEqual({ state: "deal_deleted" });
    const now = await row(l.id);
    expect(now).toMatchObject({ inCrm: false, crmRef: null });
    expect(await updateLead(l.id, memberId, now.version, { stage: "contacted" })).toMatchObject({ ok: true });
    expect(await send(l.id)).toEqual({ ok: false, error: "nothing_to_send" });
    expect(await tellErased({ scope: "deal", ref: { type: "deal", id: "unknown" }, peer: null })).toEqual(ok);
    expect(await tellErased({ scope: "recording", ref: { type: "recording", id: "x" }, peer: null })).toEqual(ok);
  });
});

describe("call recordings for Hydrophone", () => {
  const ok = { status: 200, body: { status: "applied", result: {} } };
  const sound = randomBytes(FILE_PART_BYTES + 1000);
  const segments = [{ speaker: 1, start: 0, end: 1.5, text: "Dzień dobry" }];
  const addRecording = async (leadId: string, extra: Partial<typeof leadRecording.$inferInsert> = {}, bytes: Buffer = sound) => {
    const [r] = await db.insert(leadRecording).values({ leadId, fileName: "rozmowa z Celiną.mp3", mime: "audio/mpeg", sizeBytes: bytes.length, durationMs: 90_000, status: "done", transcript: "Dzień dobry", segments, summary: { summary: "Wycena", agreements: ["Wizyta"], nextSteps: [] }, ...extra }).returning();
    await writeFile(join(dir, r.id), bytes);
    return r;
  };
  const sentLead = async () => {
    const l = await addLead();
    await send(l.id);
    await runOutbox();
    return l.id;
  };
  const request = (path: string, body: string, id: string, secret = secretIn) => new Request(`http://localhost/api/v1/connections/${path}`, { method: "POST", headers: { ...signedHeaders(secret, id, body), "ocean-connection": connectionId, "x-forwarded-for": randomUUID() }, body });
  const part = (recordingId: string, offset = 0, file = "recording", secret = secretIn) => fileRoute(request("files", JSON.stringify({ recordingId, file, offset }), randomUUID(), secret));
  const tell = async (type: string, data: object, id = randomUUID()) => {
    const response = await eventRoute(request("events", JSON.stringify({ id, type, version: 1, occurredAt: new Date().toISOString(), origin: "hydrophone", actor: null, data }), id));
    return { status: response.status, body: await response.json() };
  };
  const recordingState = async (id: string) => (await recordingStates([id])).get(id);
  const events = (type = "recording.send") => got.filter((e) => e.type === type) as unknown as { id: string; data: EventData<"recording.send"> }[];
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "ocean-recordings-"));
    vi.stubEnv("RECORDINGS_DIR", dir);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("leave only when chosen, after the lead, and are fetched whole in parts until Hydrophone has them", async () => {
    const l = await addLead();
    const [chosen, left] = [await addRecording(l.id), await addRecording(l.id)];
    answer = () => ({ status: 200, body: { status: "applied", result: { kind: "deals", pipelines: [], members: [] } } });
    const preview = await previewSend([l.id]);
    expect(preview.ok && preview.leads[0].recordings).toHaveLength(2);
    answer = accepted;
    const input = await confirmed(l.id);
    expect(await sendLeads(memberId, { ...input, leads: [{ ...input.leads[0], recordings: [chosen.id, randomUUID()] }] })).toEqual({ ok: true, sent: 1 });
    expect((await part(chosen.id)).status).toBe(404);
    await runOutbox();
    expect(got.map((e) => e.type)).toEqual(["options.get", "record.send", "recording.send"]);
    const [event] = events();
    const sha256 = createHash("sha256").update(sound).digest("hex");
    expect(event.data).toEqual({ ref: { type: "lead", id: l.id }, recording: { id: chosen.id, fileName: "rozmowa z Celiną.mp3", mime: "audio/mpeg", sizeBytes: sound.length, durationMs: 90_000, sha256, occurredAt: chosen.createdAt.toISOString() }, transcript: { text: "Dzień dobry", segments }, transcriptFile: null, summary: { summary: "Wycena", agreements: ["Wizyta"], nextSteps: [] } });
    expect(await recordingState(chosen.id)).toEqual({ state: "fetching" });
    const parts: Buffer[] = [];
    for (let offset = 0; offset < sound.length; offset += parts.at(-1)!.length) {
      const response = await part(chosen.id, offset);
      expect([response.status, response.headers.get("content-type")]).toEqual([200, "application/octet-stream"]);
      parts.push(Buffer.from(await response.arrayBuffer()));
      expect(parts.at(-1)!.length).toBe(Number(response.headers.get("content-length")));
    }
    expect(parts.map((p) => p.length)).toEqual([FILE_PART_BYTES, 1000]);
    expect(Buffer.concat(parts).equals(sound)).toBe(true);
    expect([(await part(chosen.id, sound.length)).status, (await part(left.id)).status, (await part(chosen.id, 0, "recording", newSecret())).status, (await part("../../etc/passwd")).status]).toEqual([400, 404, 401, 404]);
    expect(await tell("recording.status", { recordingId: chosen.id, state: "stored", url: `${peerUrl}/recordings/1`, code: null })).toEqual(ok);
    expect(await recordingState(chosen.id)).toEqual({ state: "stored", url: `${peerUrl}/recordings/1` });
    expect((await part(chosen.id)).status).toBe(404);
    // An older failure does not take it back, and it does not go twice.
    await tell("recording.status", { recordingId: chosen.id, state: "failed", url: null, code: "no_space" });
    expect((await recordingState(chosen.id))?.state).toBe("stored");
    expect(await sendRecording(memberId, chosen.id)).toEqual({ ok: false, error: "already_sending" });
    expect(await tell("recording.status", { recordingId: left.id, state: "stored", url: null, code: null })).toMatchObject({ status: 404 });
  });

  it("can be sent later one by one, again after a failure, and only for a lead that is there", async () => {
    const alone = await addRecording((await addLead()).id);
    expect(await sendRecording(memberId, alone.id)).toEqual({ ok: false, error: "lead_first" });
    const leadId = await sentLead();
    const [r, busy, broken, gone] = [await addRecording(leadId), await addRecording(leadId, { status: "processing" }), await addRecording(leadId, { status: "failed", error: "not_media" }), await addRecording(leadId)];
    expect([await sendRecording(memberId, busy.id), await sendRecording(memberId, broken.id)]).toEqual([{ ok: false, error: "already_sending" }, { ok: false, error: "already_sending" }]);
    const clicks = await Promise.all([1, 2, 3].map(() => sendRecording(memberId, r.id)));
    expect(clicks.filter((c) => c.ok)).toHaveLength(1);
    await rm(join(dir, gone.id));
    await sendRecording(memberId, gone.id);
    await runOutbox();
    expect(await recordingState(gone.id)).toEqual({ state: "failed", error: "file_missing", forGood: false });
    await tell("recording.status", { recordingId: r.id, state: "failed", url: null, code: "no_space" });
    expect(await recordingState(r.id)).toEqual({ state: "failed", error: "no_space", forGood: false });
    expect(await sendRecording(memberId, r.id)).toEqual({ ok: true });
    await runOutbox();
    expect(events().filter((e) => e.data.recording.id === r.id)).toHaveLength(2);
    expect(await recordingState(r.id)).toEqual({ state: "fetching" });
  });

  it("a long transcript is a file of its own, with its size and checksum", async () => {
    const leadId = await sentLead();
    const text = "Zażółć gęślą jaźń. ".repeat(20_000);
    const r = await addRecording(leadId, { transcript: text, segments: null });
    await sendRecording(memberId, r.id);
    await runOutbox();
    const { transcript, transcriptFile } = events()[0].data;
    expect(transcript).toBeNull();
    const response = await part(r.id, 0, "transcript");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(transcriptFile).toEqual({ sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    expect(JSON.parse(bytes.toString("utf8"))).toEqual({ text, segments: null });
  });

  it("an answer that comes before ours is kept", async () => {
    const leadId = await sentLead();
    const r = await addRecording(leadId);
    answer = async (event) => (event.type === "recording.send" && (await tell("recording.status", { recordingId: r.id, state: "stored", url: null, code: null })), accepted(event));
    await sendRecording(memberId, r.id);
    await runOutbox();
    expect(await recordingState(r.id)).toEqual({ state: "stored", url: null });
  });

  it("one deleted there does not go again; one deleted here while its checksum is counted does not leave", async () => {
    const leadId = await sentLead();
    const [r, big] = [await addRecording(leadId), await addRecording(leadId, {}, randomBytes(64 * 1024 ** 2))];
    await sendRecording(memberId, r.id);
    await runOutbox();
    await tell("recording.status", { recordingId: r.id, state: "stored", url: `${peerUrl}/recordings/1`, code: null });
    expect(await tell("record.erased", { scope: "recording", ref: { type: "recording", id: "theirs" }, peer: { type: "recording", id: r.id } })).toEqual(ok);
    expect(await recordingState(r.id)).toEqual({ state: "failed", error: "deleted_there", forGood: true });
    // Nor can it be fetched once more.
    expect(await recordingPart({ id: connectionId, app: "hydrophone", baseUrl: peerUrl }, { recordingId: r.id, file: "recording", offset: 0 })).toMatchObject({ ok: false, status: 404 });
    expect(await sendRecording(memberId, r.id)).toMatchObject({ ok: false });
    got.length = 0;
    await sendRecording(memberId, big.id);
    const [hash] = await Promise.all([recordingHash(big.id), db.delete(leadRecording).where(eq(leadRecording.id, big.id))]);
    expect(hash).toBeNull();
    await runOutbox();
    expect(events()).toEqual([]);
  });

  it("deleting a recording, or its lead's data, ends the fetching and tells Hydrophone", async () => {
    const leadId = await sentLead();
    const [one, two, never] = [await addRecording(leadId), await addRecording(leadId), await addRecording(leadId)];
    for (const r of [one, two]) await sendRecording(memberId, r.id);
    await runOutbox();
    expect(await deleteRecording(one.id)).toEqual({ ok: true });
    expect(await deleteRecording(never.id)).toEqual({ ok: true });
    expect((await part(one.id)).status).toBe(404);
    await runOutbox();
    const erased = () => (events("record.erased") as unknown as { data: object }[]).map((e) => e.data);
    expect(erased()).toEqual([{ scope: "recording", ref: { type: "recording", id: one.id }, peer: null }]);
    await eraseLead(leadId, memberId);
    await runOutbox();
    expect(erased().slice(1)).toHaveLength(2);
    expect(erased().slice(1)).toEqual(expect.arrayContaining([{ scope: "recording", ref: { type: "recording", id: two.id }, peer: null }, { scope: "person", ref: { type: "lead", id: leadId }, peer: { type: "person", id: "p1" } }]));
    expect(await queueErasures()).toBe(0);
  });
});
