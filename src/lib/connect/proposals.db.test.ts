import { randomBytes, randomUUID } from "node:crypto";
import { eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { apiKey, lead, leadEvent, oceanProposal, session, user } from "@/db/schema";
import { createKey, revokeKey } from "@/lib/connect/keys";
import { mcp } from "@/lib/connect/mcp";
import { approveProposal as approveAt, listProposals, rejectProposal, waitingProposals } from "@/lib/connect/proposals";
import { db } from "@/lib/db";
import { eraseLead, updateLead } from "@/lib/leads";
import { hashApiKey } from "@/lib/ocean/api-key";
import { createMember, deactivateMember } from "@/lib/team";

// These tests own the leads, tokens and proposals of the local database (stop the compose worker first).
const tag = randomBytes(4).toString("hex");
let memberId = "";
let adminId = "";
const sessionId = randomUUID();
const keys = { write: "", read: "" };

const call = async (name: string, args: object = {}, key = keys.write) => {
  const response = await mcp.handle(
    new Request("http://localhost/api/mcp", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-11-25" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }),
  );
  const raw = await response.text();
  const { result } = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? raw);
  return JSON.parse(result.content[0].text);
};
const clean = () => db.execute(sql`delete from ocean_proposal; delete from pii_token; delete from lead_event; delete from lead`);
const addLead = async (extra: Partial<typeof lead.$inferInsert> = {}) => {
  const [row] = await db
    .insert(lead)
    .values({ metaLeadId: String(Math.floor(1e15 + Math.random() * 8e15)), createdTime: new Date(), source: "native", adAccountId: "1234567890", fullName: "Łucja Wrońska", email: "lucja@klient.example", phone: "+48 600 100 200", answers: [], ...extra })
    .returning();
  return row;
};
/** Approves what the page shows now. */
const approveProposal = async (who: string, id: string) => {
  const [row] = await db.select({ version: lead.version }).from(oceanProposal).innerJoin(lead, eq(lead.id, oceanProposal.subjectId)).where(eq(oceanProposal.id, id));
  return approveAt(who, id, row?.version ?? 1);
};
const events = (id: string) => db.select().from(leadEvent).where(eq(leadEvent.leadId, id));
const stored = async (id: string) => (await db.select().from(oceanProposal).where(eq(oceanProposal.id, id)))[0];

beforeAll(async () => {
  const made = await createMember(`prop.${tag}@example.com`, "Bogna Opiekunka", `pass-${randomBytes(12).toString("hex")}`);
  if (!made.ok) throw new Error(made.error);
  memberId = made.userId;
  const admin = await createMember(`prop.admin.${tag}@example.com`, "Admin", `pass-${randomBytes(12).toString("hex")}`);
  if (!admin.ok) throw new Error(admin.error);
  adminId = admin.userId;
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: memberId, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  for (const [kind, scopes] of [["write", ["mcp", "write"]], ["read", ["mcp"]]] as const) {
    const key = await createKey(memberId, sessionId, { name: `Claude ${tag}`, scopes, days: 30 });
    if (!key.ok) throw new Error(key.error);
    keys[kind] = key.key;
  }
});
beforeEach(clean);
afterAll(async () => {
  await clean();
  await db.delete(apiKey).where(like(apiKey.name, `%${tag}`));
  await db.$client.end();
});

describe("proposals", () => {
  it("one whose values make it longer than a note is refused at once, without reading it through", async () => {
    // Eighteen long personal answers, no two words alike: every word would be looked for in all of the text.
    const word = (n: number) => `s${n.toString(26).replace(/\d/g, (d) => "qrstuvwxyz"[Number(d)])}ło`;
    const row = await addLead({ answers: Array.from({ length: 18 }, (_, a) => ({ key: `ulica ${a}`, question: "ulica i numer", answer: Array.from({ length: 300 }, (_, i) => word(1000 + a * 300 + i)).join(" ") })) });
    const { answers } = await call("get_lead", { id: row.id });
    const text = [...new Set(JSON.stringify(answers).match(/\[ADRES_\w{6}\]/g))].join(" ");
    for (let i = 0; i < 40; i++) expect((await call("propose_note", { id: row.id, text })).status).toBe("pending");
    const started = performance.now();
    const { items } = await listProposals();
    expect(items.map((i) => i.blocked)).toEqual(Array(40).fill("invalid"));
    // Some 0.4 s; reading them all through took 1.8 s.
    const took = performance.now() - started;
    expect(took).toBeLessThan(1200);
  });


  it("change nothing until a member approves, then exactly what was shown, once", async () => {
    const row = await addLead();
    const { name } = await call("get_lead", { id: row.id });
    const made = await call("propose_note", { id: row.id, text: `Rozmowa z ${name}, chce ofertę` });
    expect(made).toEqual({ proposalId: expect.any(String), status: "pending", url: expect.stringMatching(new RegExp(`/approvals#${made.proposalId}$`)) });
    expect(await events(row.id)).toEqual([]);
    // The table keeps the token; the value is only in the member's preview.
    expect(JSON.stringify(await stored(made.proposalId))).not.toContain("Wrońska");
    const { items } = await listProposals();
    expect(items).toMatchObject([{ leadName: "Łucja Wrońska", blocked: null, change: { proposed: { kind: "note", params: { text: "Rozmowa z Łucja Wrońska, chce ofertę" } } } }]);
    const decided = await Promise.all([approveProposal(memberId, made.proposalId), approveProposal(memberId, made.proposalId)]);
    expect(decided.filter((d) => d.ok)).toHaveLength(1);
    expect(decided.find((d) => !d.ok)).toEqual({ ok: false, error: "proposal_decided" });
    expect(await events(row.id)).toMatchObject([{ type: "note", body: "Rozmowa z Łucja Wrońska, chce ofertę", actorId: null, originKind: "mcp", originName: `Claude ${tag}` }]);
    expect(await stored(made.proposalId)).toMatchObject({ state: "approved", decidedById: memberId });
    expect(await waitingProposals()).toBe(0);
  });

  it("set the stage, value, meeting, contact and next contact", async () => {
    const row = await addLead();
    const meetingAt = new Date(Date.now() + 86_400_000).toISOString();
    const approve = async (tool: string, args: object) => approveProposal(memberId, (await call(tool, { id: row.id, ...args })).proposalId);
    const now = async () => (await db.select().from(lead).where(eq(lead.id, row.id)))[0];
    expect(await approve("propose_contact", { kind: "call", note: "Oddzwonić" })).toEqual({ ok: true });
    expect(await approve("propose_stage", { version: (await now()).version, stage: "meeting_booked", meetingAt })).toEqual({ ok: true });
    expect(await approve("propose_follow_up", { version: (await now()).version, at: meetingAt })).toEqual({ ok: true });
    expect(await approve("propose_stage", { version: (await now()).version, stage: "won", valueMinor: 1234500, currency: "PLN" })).toEqual({ ok: true });
    expect(await now()).toMatchObject({ stage: "won", value: "12345.00", currency: "PLN", meetingAt: new Date(meetingAt) });
  });

  it("are refused at once when they could not be applied, and leave nothing", async () => {
    const row = await addLead();
    const other = await addLead({ fullName: "Damian Lis", email: "damian@klient.example", phone: "+48 601 602 603" });
    await db.insert(leadEvent).values({ leadId: other.id, type: "note", actorId: memberId, body: "Mieszka: ul. Lipowa 7" });
    const read = await call("get_lead", { id: other.id });
    const foreign = read.name;
    const address = /\[ADRES_\w+\]/.exec(JSON.stringify(read))?.[0];
    const cases: [string, object, string][] = [
      ["propose_stage", { id: row.id, version: row.version + 1, stage: "won" }, "version_conflict"],
      ["propose_stage", { id: row.id, version: row.version, stage: "meeting_booked" }, "meeting_required"],
      ["propose_stage", { id: row.id, version: row.version, stage: "won", valueMinor: 100 }, "value_invalid"],
      ["propose_follow_up", { id: row.id, version: row.version, at: "2001-01-01T10:00:00Z" }, "follow_up_invalid"],
      ["propose_note", { id: randomUUID(), text: "x" }, "not_found"],
      ["propose_note", { id: row.id, text: `Zna ${foreign}` }, "foreign_token"],
      // Hidden by the look of an address, so only its owner gives it away.
      ["propose_note", { id: row.id, text: `ul. ${foreign} 5` }, "foreign_token"],
      ["propose_note", { id: row.id, text: `Adres: ${address}` }, "foreign_token"],
      ["propose_note", { id: row.id, text: `Kontakt: ${read.email}` }, "foreign_token"],
      ["propose_note", { id: row.id, text: "Rozmowa z [OSOBA_000000]" }, "foreign_token"],
      ["propose_note", { id: row.id, text: `Rozmawiał ${read.history[0].author.memberName}` }, "foreign_token"],
      ["propose_note", { id: row.id, text: "x", ownerId: memberId }, "invalid_input"],
      ["propose_note", { id: row.id, text: "Oddzwonić\u{e0041}\u{e0042}" }, "invalid_input"],
      ["propose_contact", { id: row.id, kind: "call", note: "a\u202eb" }, "invalid_input"],
      ["propose_note", { id: row.id, text: "  " }, "invalid_input"],
    ];
    for (const [tool, args, code] of cases) expect([tool, code, (await call(tool, args)).error?.code]).toEqual([tool, code, code]);
    expect((await call("propose_note", { id: row.id, text: "x" }, keys.read)).error.code).toBe("unknown_tool");
    expect(await db.select().from(oceanProposal)).toEqual([]);
    expect(await events(row.id)).toEqual([]);
    expect((await db.select().from(lead).where(eq(lead.id, row.id)))[0].version).toBe(row.version);
  });

  it("are closed, not applied, when the lead changed or they were rejected or expired", async () => {
    const row = await addLead();
    const propose = async (stage: string, version: number) => (await call("propose_stage", { id: row.id, version, stage })).proposalId as string;
    const stale = await propose("qualified", row.version);
    const changed = await updateLead(row.id, memberId, row.version, { stage: "contacted" });
    if (!changed.ok) throw new Error(changed.error);
    expect((await listProposals()).items).toMatchObject([{ blocked: "changed", change: null }]);
    expect(await approveProposal(memberId, stale)).toEqual({ ok: false, error: "proposal_changed" });
    expect(await stored(stale)).toMatchObject({ state: "expired", errorCode: "changed" });
    const refused = await propose("lost", changed.version);
    expect(await rejectProposal(memberId, refused)).toEqual({ ok: true });
    expect(await approveProposal(memberId, refused)).toEqual({ ok: false, error: "proposal_decided" });
    const old = await propose("lost", changed.version);
    await db.update(oceanProposal).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(oceanProposal.id, old));
    expect(await approveProposal(memberId, old)).toEqual({ ok: false, error: "proposal_decided" });
    expect([await waitingProposals(), (await listProposals()).items]).toEqual([0, []]);
    expect((await db.select().from(lead).where(eq(lead.id, row.id)))[0].stage).toBe("contacted");
  });

  it("go with the person's data, and a deactivated member cannot decide", async () => {
    const row = await addLead();
    const { proposalId } = await call("propose_note", { id: row.id, text: "Oddzwonić" });
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, memberId));
    // A key of a deactivated member stops too, so only the decision is checked here.
    expect(await approveProposal(memberId, proposalId)).toEqual({ ok: false, error: "unauthorized" });
    await db.update(user).set({ deactivatedAt: null }).where(eq(user.id, memberId));
    expect(await eraseLead(row.id, memberId)).toEqual({ ok: true });
    expect(await db.select().from(oceanProposal)).toEqual([]);
    expect((await call("propose_note", { id: row.id, text: "x" })).error.code).toBe("not_found");
  });

  it("show everything they do, and are looked at again when the lead moved on", async () => {
    const row = await addLead({ followUpAt: new Date("2027-01-10T10:00:00Z"), value: "50000.00", currency: "PLN" });
    const contact = (await call("propose_contact", { id: row.id, kind: "call" })).proposalId;
    const lost = (await call("propose_stage", { id: row.id, version: row.version, stage: "lost" })).proposalId;
    await call("propose_stage", { id: row.id, version: row.version, stage: "won", valueMinor: 100, currency: "PLN" });
    const { items } = await listProposals();
    expect(items.map((i) => [i.id, i.change?.before.stage, i.change?.after.stage, i.change?.after.followUpAt, i.change?.before.value, i.change?.after.value]).slice(0, 2)).toEqual([
      [contact, "new", "contacted", row.followUpAt, "50000.00", "50000.00"],
      [lost, "new", "lost", null, "50000.00", "50000.00"],
    ]);
    expect(items[2].change?.after.value).toBe("1.00");
    // Looking changed nothing.
    expect((await db.select().from(lead).where(eq(lead.id, row.id)))[0]).toEqual(row);
    await updateLead(row.id, memberId, row.version, { stage: "contacted" });
    expect(await approveAt(memberId, contact, row.version)).toEqual({ ok: false, error: "proposal_outdated" });
    expect((await stored(contact)).state).toBe("pending");
    expect(await approveProposal(memberId, contact)).toEqual({ ok: true });
  });

  it("do not wait for each other when the lead is erased at the same moment", async () => {
    for (let i = 0; i < 15; i++) {
      const row = await addLead();
      const { proposalId } = await call("propose_note", { id: row.id, text: "Oddzwonić" });
      const [approved, erased] = await Promise.all([approveAt(memberId, proposalId, row.version), eraseLead(row.id, memberId)]);
      expect(erased).toEqual({ ok: true });
      expect([{ ok: true }, { ok: false, error: "proposal_decided" }, { ok: false, error: "proposal_gone" }]).toContainEqual(approved);
      expect((await events(row.id)).filter((e) => e.body)).toEqual([]);
    }
  });

  it("may use the lead's own data, also when it was pasted with invisible characters", async () => {
    const row = await addLead({ phone: "\u202a+48 600 100 200\u202c" });
    const { phone } = await call("get_lead", { id: row.id });
    const { proposalId } = await call("propose_note", { id: row.id, text: `Dzwonić pod ${phone} 👩\u200d💻` });
    expect(await approveProposal(memberId, proposalId)).toEqual({ ok: true });
    expect((await events(row.id))[0].body).toContain("600 100 200");
  });

  it("stop at 100 waiting for one key", async () => {
    const row = await addLead();
    await db.insert(oceanProposal).values(Array.from({ length: 100 }, () => ({ source: "mcp" as const, sourceId: randomUUID(), sourceName: "x", kind: "note" as const, subjectType: "lead" as const, subjectId: row.id, subjectVersion: 1, params: { text: "x" }, expiresAt: new Date(Date.now() + 1e6) })));
    expect((await call("propose_note", { id: row.id, text: "x" })).status).toBe("pending");
    const [key] = await db.select({ id: apiKey.id }).from(apiKey).where(sql`${apiKey.name} = ${`Claude ${tag}`} and 'write' = any(${apiKey.scopes})`);
    await db.update(oceanProposal).set({ sourceId: key.id });
    expect((await call("propose_note", { id: row.id, text: "x" })).error.code).toBe("too_many_waiting");
  });

  it("close when their key is revoked, on its own or with the member's password", async () => {
    const row = await addLead();
    for (const revoke of [(id: string) => revokeKey(memberId, id), () => deactivateMember(adminId, memberId)]) {
      const made = await createKey(memberId, sessionId, { name: `Gone ${tag}`, scopes: ["mcp", "write"], days: 30 });
      if (!made.ok) throw new Error(made.error);
      const { proposalId } = await call("propose_note", { id: row.id, text: "x" }, made.key);
      const [key] = await db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.hash, hashApiKey(made.key)));
      expect(await revoke(key.id)).toEqual({ ok: true });
      expect(await stored(proposalId)).toMatchObject({ state: "expired", errorCode: "key_revoked", decidedById: null });
      expect(await approveProposal(adminId, proposalId)).toEqual({ ok: false, error: "proposal_decided" });
    }
  });
});
