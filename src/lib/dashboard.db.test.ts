import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adAccount, adDay, lead } from "@/db/schema";
import { db } from "@/lib/db";
import { waitingForContact } from "@/lib/leads";
import { figuresOf } from "@/test/scope";
import { createMember } from "@/lib/team";

// Feature 011: "today so far" is compared with yesterday up to the same time. 11:00 UTC on 10 December is noon in
// Warsaw (half the day gone) and 06:00 in New York (a quarter). These tests own the ads and leads tables.
const now = new Date("2026-12-10T11:00:00Z");
const today = "2026-12-10";
const at = (iso: string) => new Date(iso);
let memberId: string;

async function clean() {
  await db.execute(sql`delete from lead_event; delete from lead; delete from ad_day; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account`);
}

beforeAll(async () => {
  await clean();
  const tag = randomBytes(4).toString("hex");
  const member = await createMember(`dashboard.${tag}@db-test.example`, "Dashboard Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  memberId = member.userId;
  const account = (id: string, currency: string, timeZone: string) => ({ id, name: `Account ${id}`, status: 1, currency, timeZone, tracked: true, storedSince: "2026-11-11", lastSyncedAt: now });
  await db.insert(adAccount).values([account("901", "PLN", "Europe/Warsaw"), account("902", "PLN", "America/New_York"), account("903", "EUR", "Europe/Warsaw")]);
  const day = (adId: string, adAccountId: string, d: string, spend: string) => ({ adId, day: d, adAccountId, campaignId: `c${adAccountId}`, adsetId: `s${adAccountId}`, spend, impressions: BigInt(0), clicks: BigInt(0) });
  await db.insert(adDay).values([day("11", "901", "2026-12-09", "100"), day("11", "901", today, "30"), day("21", "902", "2026-12-09", "80"), day("31", "903", "2026-12-09", "999")]);
  const paid = (metaLeadId: string, adAccountId: string, created: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({
    metaLeadId,
    source: "zernio" as const,
    adAccountId,
    adId: `${adAccountId}1`,
    createdTime: at(created),
    ...extra,
  });
  await db.insert(lead).values([
    // Qualified and won before the cutoff (yesterday 11:00 UTC): counted as such.
    paid("Y1", "901", "2026-12-09T08:00:00Z", { firstContactAt: at("2026-12-09T09:00:00Z"), meetingBookedAt: at("2026-12-09T09:30:00Z"), qualifiedAt: at("2026-12-09T10:00:00Z"), stage: "won", wonAt: at("2026-12-09T10:30:00Z"), value: "200", currency: "PLN" }),
    // Qualified only after the cutoff: a lead, not yet qualified at this time yesterday.
    paid("Y2", "901", "2026-12-09T09:00:00Z", { firstContactAt: at("2026-12-09T14:00:00Z"), meetingBookedAt: at("2026-12-09T14:30:00Z"), qualifiedAt: at("2026-12-09T15:00:00Z"), stage: "qualified" }),
    // Created after the cutoff.
    paid("Y3", "901", "2026-12-09T12:00:00Z"),
    // 00:30 on 9 December in Warsaw: yesterday there.
    paid("Y4", "901", "2026-12-08T23:30:00Z"),
    // 00:30 on 10 December in Warsaw: today.
    paid("Y5", "901", "2026-12-09T23:30:00Z"),
    // 05:00 on 9 December in New York.
    paid("Y6", "902", "2026-12-09T10:00:00Z"),
    paid("Y7", "903", "2026-12-09T09:00:00Z"),
  ]);
});

afterAll(async () => {
  await clean();
  await db.$client.end();
});

describe("same time yesterday", () => {
  it("scales yesterday's spend by the part of the day gone in each account's time zone and counts leads up to 24 hours ago", async () => {
    // 100 × 1/2 (Warsaw, noon) + 80 × 1/4 (New York, 6:00).
    expect((await figuresOf({ kind: "currency", currency: "PLN" }, { since: today, until: today }, { now })).before).toMatchObject({ spend: 70, impressions: 0, clicks: 0, leads: 4, meetings: 1, qualified: 1, won: 1, wonValued: 1, revenue: 200 });
  });

  it("keeps currencies and accounts apart", async () => {
    expect((await figuresOf({ kind: "currency", currency: "EUR" }, { since: today, until: today }, { now })).before).toMatchObject({ spend: 499.5, leads: 1, revenue: 0 });
    expect((await figuresOf({ kind: "account", id: "902" }, { since: today, until: today }, { now })).before).toMatchObject({ spend: 20, leads: 1, qualified: 0 });
  });
});

describe("waiting for contact", () => {
  it("counts uncontacted leads by waiting time, the member's overdue follow-ups and lists the oldest five", async () => {
    await db.execute(sql`delete from lead`);
    const minutes = (m: number) => new Date(now.getTime() - m * 60_000);
    const fresh = (metaLeadId: string, createdTime: Date, extra: Partial<typeof lead.$inferInsert> = {}) => ({ metaLeadId, source: "zernio" as const, adAccountId: "901", createdTime, ...extra });
    await db.insert(lead).values([
      fresh("W1", minutes(2)),
      fresh("W2", minutes(10), { formName: "Winter form" }),
      fresh("W3", minutes(90)),
      fresh("W4", minutes(3000), { formName: "Old form" }),
      // Contacted (with a follow-up already due), not ours yet (ad not resolved) or past New: not waiting.
      fresh("W5", minutes(3000), { firstContactAt: minutes(2900), stage: "contacted", ownerId: memberId, followUpAt: minutes(30) }),
      fresh("W6", minutes(3000), { adAccountId: null }),
      fresh("W7", minutes(3000), { stage: "disqualified" }),
      // A follow-up later today: not overdue yet.
      fresh("W8", minutes(3000), { firstContactAt: minutes(2900), stage: "contacted", ownerId: memberId, followUpAt: minutes(-30) }),
    ]);
    const waiting = await waitingForContact(memberId, now);
    expect(waiting.ages).toEqual({ "5m": 3, "1h": 2, "24h": 1 });
    expect(waiting.overdueFollowUps).toBe(1);
    expect(waiting.oldest.map((l) => l.formName)).toEqual(["Old form", null, "Winter form", null]);
    expect([waiting.meetingsToday, waiting.nextMeetings]).toEqual([0, []]);
  });

  it("of many waiting leads lists the five longest by their first names, those of one moment always in the same order", async () => {
    await db.execute(sql`delete from lead`);
    const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
    const names = ["  Ewa Nowak", "Jan\u00a0Maria Kowal", null, "Ola\tLis", "Piotr", "Adam Wilk"];
    // The first six came at the same moment, two days ago; the last ones are the newest. Written in the opposite order.
    await db.insert(lead).values(
      Array.from({ length: 30 }, (_, n) => ({ id: id(n), metaLeadId: `N${n}`, source: "zernio" as const, adAccountId: "901", fullName: n < 6 ? names[n] : `Nowy Lead ${n}`, createdTime: new Date(now.getTime() - (n < 6 ? 2 * 86_400_000 : (30 - n) * 60_000)) })).reverse(),
    );
    const waiting = await waitingForContact(memberId, now);
    expect(waiting.oldest.map((l) => [l.id, l.firstName])).toEqual([[id(0), "Ewa"], [id(1), "Jan"], [id(2), null], [id(3), "Ola"], [id(4), "Piotr"]]);
    expect(waiting.oldest[0].createdTime).toEqual(new Date(now.getTime() - 2 * 86_400_000));
    // Waiting from 1 to 24 minutes, and the six.
    expect(waiting.ages).toEqual({ "5m": 25, "1h": 6, "24h": 6 });
  });

  it("counts today's booked meetings (Warsaw day) and lists the next three with their time and first name only (feature 017)", async () => {
    await db.execute(sql`delete from lead`);
    const meeting = (metaLeadId: string, meetingAt: string, extra: Partial<typeof lead.$inferInsert> = {}) => ({
      metaLeadId,
      source: "zernio" as const,
      adAccountId: "901",
      createdTime: at("2026-12-01T10:00:00Z"),
      stage: "meeting_booked" as const,
      formName: metaLeadId,
      meetingAt: at(meetingAt),
      ...extra,
    });
    await db.insert(lead).values([
      // 00:30 on 10 December in Warsaw, already past: counted, not listed.
      meeting("M1", "2026-12-09T23:30:00Z"),
      meeting("M2", "2026-12-10T15:00:00Z", { fullName: "Anna\u00a0Maria\tKowalska" }),
      meeting("M3", "2026-12-10T12:00:00Z", { fullName: "  Jan  " }),
      meeting("M4", "2026-12-10T22:00:00Z"),
      meeting("M5", "2026-12-10T20:00:00Z"),
      // 00:30 on 11 December in Warsaw: tomorrow.
      meeting("M6", "2026-12-10T23:30:00Z"),
      // Today, but no longer booked.
      meeting("M7", "2026-12-10T13:00:00Z", { stage: "qualified" }),
    ]);
    const waiting = await waitingForContact(memberId, now);
    expect(waiting.meetingsToday).toBe(5);
    expect(waiting.nextMeetings.map((m) => [m.formName, m.meetingAt?.toISOString()])).toEqual([
      ["M3", "2026-12-10T12:00:00.000Z"],
      ["M2", "2026-12-10T15:00:00.000Z"],
      ["M5", "2026-12-10T20:00:00.000Z"],
    ]);
    expect(waiting.nextMeetings.map((m) => m.firstName)).toEqual(["Jan", "Anna", null]);
  });
});
