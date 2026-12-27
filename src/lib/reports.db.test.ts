import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { accountEvent, ad, adAccount, adDay, adMedia, adset, campaign, generationCost, lead, leadEvent, report, user } from "@/db/schema";
import { syncWindow } from "@/lib/ads-sync";
import type { aiJson } from "@/lib/ai-text";
import { db } from "@/lib/db";
import { imageSize } from "@/lib/image-metadata";
import { eraseLead } from "@/lib/leads";
import { renderReport, ReportError } from "@/lib/report/render";
import { addDays } from "@/lib/report-period";
import { approveReport, changeReport, createReport, deleteReport, draftFor, expireReports, listReports, makeReport, pendingReports, remakeReport, reportFile, reportFor, saveComment } from "@/lib/reports";
import { createMember } from "@/lib/team";
import { knowLeads } from "@/test/leads-known";
import { flat, pdfPages } from "@/test/pdf-text";

// Feature 028. These tests own the ads, lead and report tables. Files go to a temporary RECORDINGS_DIR, and the PDF is
// made by the bundle the image runs.
const dir = mkdtempSync(join(tmpdir(), "reports-"));
const thread = join(dir, "report.mjs");
const today = syncWindow("Europe/Warsaw").until;
const day = (back: number) => addDays(today, -back);
const week = { since: day(7), until: day(1) };
const PERSON = { fullName: "Zenobia SEKRETNA", email: "zenobia.sekretna@example.com", phone: "+48600700800", answers: [{ key: "q", question: "Kiedy?", answer: "SEKRET-ODPOWIEDZ" }] };
let member: string;
let other: string;
const queued: string[] = [];
const queue = async (id: string) => void queued.push(id);
const make = (id: string) => makeReport(id, { render: (data) => renderReport(data, { thread }) });

const clean = () => db.execute(sql`delete from report; delete from lead_event; delete from lead; delete from period_cache; delete from breakdown_cache; delete from ad_score; delete from ad_media; delete from ad_day; delete from adset; delete from ad; delete from campaign; delete from ad_account`);

type Read = NonNullable<Parameters<typeof createReport>[2]>["read"];
type Breakdown = NonNullable<Parameters<typeof createReport>[2]>["breakdown"];
/** Meta answers: reach of both periods, and every split. */
const read: Read = async (_, account, { since, until }) => {
  await db.execute(sql`insert into period_cache (ad_account_id, level, since, until, objects, fetched_at) values (${account}, 'account', ${since}, ${until}, ${JSON.stringify({ [account]: { reach: 1000, impressions: 2500, spend: 300, uniqueOutboundClicks: 20 } })}::jsonb, now()) on conflict do nothing`);
  return null;
};
const breakdown: Breakdown = async (_, { dimension }) => ({ ok: true, fetchedAt: new Date(), breakdown: { resultType: "lead", segments: [{ key: dimension === "placement" ? "facebook:feed" : dimension === "age" ? "35-44" : "female", spend: 300, impressions: 9, linkClicks: null, results: 6 }] } });
const meta = { read, breakdown };
const request = { accountId: "2801", period: week, template: "client" as const, locale: "pl" as const, without: [] };
async function draft(over: Partial<typeof request> | { template: "team" } = {}) {
  const made = await createReport(member, { ...request, ...over }, meta);
  if (!made.ok) throw new Error(made.error);
  return made.id;
}
const row = async (id: string) => (await reportFor(id))!;
const files = () => (existsSync(join(dir, "reports")) ? readdirSync(join(dir, "reports")) : []);

beforeAll(async () => {
  execFileSync("pnpm", ["build:server", `--outdir=${dir}`], { stdio: "ignore" });
  process.env.RECORDINGS_DIR = dir;
  const tag = randomBytes(4).toString("hex");
  const people = await Promise.all(["Ala", "Olek"].map((name) => createMember(`report-${name}.${tag}@db-test.example`, name, "db-test-password-1234")));
  [member, other] = people.map((p) => (p.ok ? p.userId : ""));
}, 60_000);
beforeEach(async () => {
  await clean();
  rmSync(join(dir, "reports"), { recursive: true, force: true });
  queued.length = 0;
  await db.insert(adAccount).values({ id: "2801", name: 'Łódzka "Klinika"/Zdrowie', currency: "PLN", timeZone: "Europe/Warsaw", status: 1, tracked: true, lastSyncedAt: new Date(), storedSince: day(29), createdAt: new Date(Date.now() - 90 * 864e5) });
  await db.insert(campaign).values({ id: "281", adAccountId: "2801", name: "Zimowa", objective: "OUTCOME_LEADS", status: "active" });
  await db.insert(adset).values({ id: "5281", adAccountId: "2801", campaignId: "281", name: "Set", ownStatus: "active", effectiveStatus: "ACTIVE" });
  await db.insert(ad).values([1, 2].map((n) => ({ id: `928${n}`, adAccountId: "2801", campaignId: "281", adsetId: "5281", name: `Reklama ${n}`, status: "active" as const, ownStatus: "active" as const, effectiveStatus: "ACTIVE" })));
  for (const [adId, back, spend, leads] of [["9281", 3, 100, 10], ["9281", 10, 100, 5], ["9282", 3, 400, 3], ["9282", 10, 100, 5]] as const) {
    const inside = { adAccountId: "2801", campaignId: "281", adsetId: "5281", adId };
    await db.insert(adDay).values({ ...inside, day: day(back), spend: String(spend), impressions: BigInt(spend * 10), clicks: BigInt(spend), linkClicks: BigInt(spend), purchases: BigInt(2), purchaseValue: "900" });
    await db.insert(lead).values(Array.from({ length: leads }, (_, i) => ({ ...inside, ...PERSON, metaLeadId: `r${adId}${back}${i}`, source: "native" as const, createdTime: new Date(`${day(back)}T12:00:00Z`) })));
  }
  await knowLeads();
});
afterAll(async () => {
  await clean();
  await db.$client.end();
  rmSync(dir, { recursive: true, force: true });
});

it("freezes the figures, is approved, made and downloaded, and stays the same when the account changes", async () => {
  const id = await draft();
  expect(await row(id)).toMatchObject({ state: "draft", author: "Ala", accountName: 'Łódzka "Klinika"/Zdrowie', ...week, frozen: { panel: { headline: { spend: { value: 500, previous: 200 }, leads: { value: 13, previous: 10 } }, changes: null }, live: { reach: { value: 1000 }, uniqueOutboundCtr: { value: 0.02 }, roasPurchases: { value: 1800 / 500 } } } });
  await db.update(adDay).set({ spend: "99999" });

  expect(await approveReport(member, id, 1, "Dobry tydzień.", queue)).toEqual({ ok: true });
  expect(queued).toEqual([id]);
  // Twice: the second press approves nothing more.
  expect(await approveReport(member, id, 1, "Dobry tydzień.", queue)).toEqual({ ok: false, error: "report_changed" });
  expect(await reportFile(id)).toBeNull();
  expect(await make(id)).toBe("ready");
  expect(await make(id)).toBe("skipped");

  const file = (await reportFile(id))!;
  expect(file.name).toBe(`raport-lodzka-klinikazdrowie-${week.since}-${week.until}.pdf`);
  const pdf = readFileSync(file.path);
  expect(pdf.length).toBe(file.size);
  const text = flat(pdfPages(pdf).join("\n"));
  for (const words of ["500,00 zł", "Dobry tydzień.", "Zimowa", "Reklama 1", "3,6×", "Kobiety"]) expect(text).toContain(words);
  expect(files()).toEqual([`${id}.pdf`]);
  expect((await db.select({ type: accountEvent.type, detail: accountEvent.detail }).from(accountEvent).where(eq(accountEvent.actorId, member))).at(-1)).toMatchObject({ type: "report_approved", detail: expect.stringContaining("client") });
}, 60_000);

it("the AI is paid once for one asking, however often it arrives", async () => {
  const id = await draft();
  const key = crypto.randomUUID();
  // Reserves as `aiJson` does.
  const ask = vi.fn(async (input: { task?: string }) => {
    await db.insert(generationCost).values({ kind: "report", taskUuid: input.task, cost: "0.01" });
    return { ok: true, data: { paragraphs: ["Leadów jest więcej."] }, provider: "runware", model: "m", costUsd: 0 };
  });
  const deps = { ask: ask as unknown as typeof aiJson };
  expect(await draftFor(member, id, 1, key, deps)).toMatchObject({ ok: true });
  expect(await draftFor(member, id, 1, key, deps)).toEqual({ ok: false, error: "report_draft_twice" });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(await draftFor(member, id, 1, crypto.randomUUID(), deps)).toMatchObject({ ok: true });
});

it("holds no person: not in the frozen row, the AI's input or the PDF, and erasing a lead changes nothing", async () => {
  const [one] = await db.select().from(lead).limit(1);
  await db.insert(leadEvent).values({ leadId: one.id, type: "note", body: "SEKRET-NOTATKA" });
  const ids = [await draft(), await draft({ template: "team" })];
  const secrets = /sekret|zenobia|48600700800|Kiedy\?/i;
  let asked = "";
  const ask = (async (input: { system: string; user: string }) => {
    asked += input.system + input.user;
    return { ok: true, data: { paragraphs: ["Leadów jest więcej.", "Warto pilnować kosztu."] }, provider: "runware", model: "m", costUsd: 0 };
  }) as unknown as typeof aiJson;
  for (const id of ids) {
    const before = await row(id);
    expect(JSON.stringify(before)).not.toMatch(secrets);
    expect(await draftFor(member, id, 1, crypto.randomUUID(), { ask })).toEqual({ ok: true, version: 1, comment: "Leadów jest więcej.\n\nWarto pilnować kosztu." });
    // The draft is only an answer.
    expect((await row(id)).comment).toBe("");
    await approveReport(member, id, 1, "", queue);
    await make(id);
    expect(flat(pdfPages(readFileSync((await reportFile(id))!.path)).join("\n"))).not.toMatch(secrets);
  }
  expect(asked).toContain("Zimowa");
  expect(asked).not.toMatch(secrets);
  const kept = await row(ids[0]);
  await eraseLead(one.id, member);
  expect((await row(ids[0])).frozen).toEqual(kept.frozen);
}, 60_000);

it("says what Meta did not tell before anything is drafted, and drafts without it only when told so", async () => {
  const deaf = { read: async () => "rate_limited" as const, breakdown: (async (_, r) => (r.dimension === "age" ? { ok: false, error: "meta_unavailable" } : breakdown!(_, r))) as Breakdown };
  expect(await createReport(member, request, deaf)).toEqual({ ok: false, error: "report_missing", missing: ["reach", "age"] });
  // What it was told does not cover what is missing now.
  expect(await createReport(member, { ...request, without: ["reach"] }, deaf)).toMatchObject({ error: "report_missing" });
  expect(await db.$count(report)).toBe(0);
  const made = await createReport(member, { ...request, without: ["reach", "age"] }, deaf);
  const { frozen } = await row(made.ok ? made.id : "");
  expect([frozen.live.reach.value, frozen.segments.age]).toEqual([null, null]);
  await approveReport(member, made.ok ? made.id : "", 1, "", queue);
  await make(queued[0]);
  const text = flat(pdfPages(readFileSync((await reportFile(queued[0]))!.path)).join("\n"));
  expect(text).toContain("Wiek: nie udało się odczytać tego podziału z Meta.");
  expect(text).toContain("Zasięg—brak danych");
  // Three weeks back there is no period before; two months back not even the period.
  expect(await createReport(member, { ...request, period: { since: day(21), until: day(1) } }, meta)).toMatchObject({ missing: ["before"] });
  expect(await createReport(member, { ...request, period: { since: day(60), until: day(1) } }, meta)).toEqual({ ok: false, error: "report_days" });
  // The account's figures end before the period does.
  await db.update(adAccount).set({ lastSyncedAt: new Date(Date.now() - 3 * 864e5) });
  expect(await createReport(member, request, meta)).toEqual({ ok: false, error: "report_stale" });
  // Just after midnight, with a sync from the evening: nothing of the new day is known, and that is no 0.
  const tomorrow = addDays(today, 1);
  await db.update(adAccount).set({ lastSyncedAt: new Date(`${today}T20:30:00Z`) });
  expect(await createReport(member, { ...request, period: { since: tomorrow, until: tomorrow } }, { ...meta, now: new Date(`${tomorrow}T01:00:00Z`) })).toEqual({ ok: false, error: "report_stale" });
  await db.update(adAccount).set({ lastSyncedAt: new Date() });
  await db.execute(sql`delete from lead; delete from ad_day`);
  expect(await createReport(member, request, meta)).toEqual({ ok: false, error: "report_empty" });
  expect(await createReport(member, { ...request, accountId: "9" }, meta)).toEqual({ ok: false, error: "report_untracked" });
}, 60_000);

it("compares no reach while the period runs into today, and says how the one before was counted", async () => {
  const asked: string[] = [];
  const made = await createReport(member, { ...request, period: { since: day(6), until: today } }, { breakdown, read: async (...args) => (asked.push(args[2].until), read!(...args)) });
  const { frozen } = await row(made.ok ? made.id : "");
  expect(asked).toEqual([today]);
  expect(frozen).toMatchObject({ panel: { untilNow: true }, live: { reach: { value: 1000, previous: null, change: null }, roasPurchases: { previous: null } } });
  await approveReport(member, made.ok ? made.id : "", 1, "", queue);
  await make(queued[0]);
  expect(flat(pdfPages(readFileSync((await reportFile(queued[0]))!.path)).join("\n"))).toContain("do tej samej godziny");
}, 60_000);

it("calls nothing better or worse in a short period that runs into today", async () => {
  const id = await draft({ template: "team", period: { since: day(5), until: today } } as never);
  expect((await row(id)).frozen.panel).toMatchObject({ tooEarly: true, headline: { leads: { value: 13, previous: 10 } } });
  await approveReport(member, id, 1, "", queue);
  await make(id);
  const text = flat(pdfPages(readFileSync((await reportFile(id))!.path)).join("\n"));
  expect(text).toMatch(/Wydatków i kosztów nie ?porównujemy\./);
  expect(text).toContain("wcześniej 10");
  // "Im niższy, tym lepiej" in the glossary is of no figure.
  expect(text.replace(/tym ?lepiej/, "")).not.toMatch(/lepiej|gorzej|Największy spadek|nie ma z czym porównać/);
}, 60_000);

it("takes the approval and the file back with every change, also while it is made", async () => {
  const id = await draft();
  const approve = async () => approveReport(member, id, (await row(id)).version, (await row(id)).comment, queue);
  const longer = { since: day(8), until: day(2) };
  const changes: [string, (version: number) => Promise<{ ok: boolean }>][] = [
    ["comment", (v) => saveComment(id, v, "Inny komentarz")],
    ["template", (v) => changeReport(member, id, v, { ...request, template: "team" } as never, meta)],
    ["language", (v) => changeReport(member, id, v, { ...request, template: "team", locale: "en" } as never, meta)],
    ["period", (v) => changeReport(member, id, v, { ...request, template: "team", period: longer } as never, meta)],
  ];
  for (const [what, run] of changes) {
    expect(await approve(), what).toEqual({ ok: true });
    expect(await make(id), what).toBe("ready");
    const { version } = await row(id);
    expect(await run(version), what).toEqual({ ok: true, id });
    expect(await row(id), what).toMatchObject({ state: "draft", approvedAt: null, approvedById: null, version: version + 1 });
    expect(files(), what).toEqual([]);
  }
  expect(await row(id)).toMatchObject({ comment: "Inny komentarz", ...longer, locale: "pl" });
  // Somebody else's change since the page was opened.
  expect(await saveComment(id, 1, "Stara karta")).toEqual({ ok: false, error: "report_changed" });

  await approve();
  const outcome = await makeReport(id, {
    render: async () => {
      await saveComment(id, (await row(id)).version, "W trakcie");
      return Buffer.from("%PDF");
    },
  });
  expect([outcome, (await row(id)).state, files()]).toEqual(["skipped", "draft", []]);
}, 60_000);

it("keeps a comment from readers it was not written for, and drops an AI draft of a report that changed", async () => {
  await db.insert(adAccount).values({ id: "2802", name: "Inny klient", currency: "PLN", timeZone: "Europe/Warsaw", status: 1, tracked: true, lastSyncedAt: new Date(), storedSince: day(29), createdAt: new Date(Date.now() - 90 * 864e5) });
  await db.insert(campaign).values({ id: "282", adAccountId: "2802", name: "Inna", objective: "OUTCOME_LEADS", status: "active" });
  await db.insert(ad).values({ id: "9290", adAccountId: "2802", campaignId: "282", name: "Inna", status: "active" });
  await db.insert(adDay).values({ adAccountId: "2802", campaignId: "282", adId: "9290", day: day(3), spend: "50", impressions: BigInt(1), clicks: BigInt(1) });
  const id = await draft({ template: "team" });
  const change = async (over: object) => changeReport(member, id, (await row(id)).version, { ...request, ...over }, meta);
  const write = async (comment: string) => saveComment(id, (await row(id)).version, comment);
  await write("Limit CPL to 45 zł.");
  await change({ template: "team", locale: "en" });
  expect((await row(id)).comment).toBe("Limit CPL to 45 zł.");
  await change({ template: "client", locale: "en" });
  expect((await row(id)).comment).toBe("");
  await write("Dla klienta A.");
  expect(await change({ accountId: "2802" })).toEqual({ ok: true, id });
  expect(await row(id)).toMatchObject({ comment: "", accountName: "Inny klient" });
  // From the client to the team nothing is given away.
  await write("Dla klienta.");
  await change({ accountId: "2802", template: "team" });
  expect((await row(id)).comment).toBe("Dla klienta.");

  const { version } = await row(id);
  let asked = 0;
  const ask = (async () => {
    asked++;
    await change({ accountId: "2802", template: "client" });
    return { ok: true, data: { paragraphs: ["Maks. CPL to 45 zł."] }, provider: "runware", model: "m", costUsd: 0 };
  }) as unknown as typeof aiJson;
  expect(await draftFor(member, id, version, crypto.randomUUID(), { ask })).toEqual({ ok: false, error: "report_draft_stale" });
  // Nor is it asked for a report the member does not see any more.
  expect(await draftFor(member, id, version, crypto.randomUUID(), { ask })).toEqual({ ok: false, error: "report_draft_stale" });
  expect(asked).toBe(1);
}, 60_000);

it("names the team's file, and makes one again whose file is lost", async () => {
  const id = await draft({ template: "team" });
  await approveReport(member, id, 1, "", queue);
  await make(id);
  const file = (await reportFile(id))!;
  expect(file.name).toBe(`raport-zespol-lodzka-klinikazdrowie-${week.since}-${week.until}.pdf`);
  expect(await listReports()).toMatchObject([{ state: "ready", lost: false }]);
  expect(await remakeReport(id, queue)).toEqual({ ok: false, error: "report_changed" });
  rmSync(file.path);
  expect(await listReports()).toMatchObject([{ state: "ready", lost: true }]);
  expect(await remakeReport(id, queue)).toEqual({ ok: true });
  expect(await make(id)).toBe("ready");
}, 60_000);

it("does not begin a third time what ended the worker twice", async () => {
  const id = await draft();
  await approveReport(member, id, 1, "", queue);
  // The worker is killed: nobody writes how it went.
  const killed = () => void makeReport(id, { render: () => new Promise(() => {}) });
  const making = () => vi.waitFor(async () => expect((await row(id)).state).toBe("making"), { timeout: 5000 });
  killed();
  await making();
  expect(await pendingReports(true)).toEqual([id]);
  killed();
  await making();
  expect(await pendingReports(true)).toEqual([]);
  expect(await row(id)).toMatchObject({ state: "failed", error: "report_failed" });
  // A member may ask again, and it counts from the start.
  expect(await remakeReport(id, queue)).toEqual({ ok: true });
  expect(await make(id)).toBe("ready");
}, 60_000);

it("lets an old worker that still draws neither replace nor remove what the new one makes", async () => {
  const id = await draft();
  await approveReport(member, id, 1, "", queue);
  const old = Promise.withResolvers<Buffer>();
  const failing = Promise.withResolvers<Buffer>();
  const making = (attempts: number) => vi.waitFor(async () => expect(await row(id)).toMatchObject({ state: "making", attempts }), { timeout: 5000 });
  const first = makeReport(id, { render: () => old.promise });
  await making(1);
  // The new worker takes it up while the first is at it.
  expect(await pendingReports(true)).toEqual([id]);
  const second = makeReport(id, { render: () => failing.promise });
  await making(2);
  old.resolve(Buffer.from("%PDF old"));
  expect(await first).toBe("skipped");
  expect(await row(id)).toMatchObject({ state: "making", attempts: 2 });
  failing.resolve(Buffer.from("%PDF new"));
  expect(await second).toBe("ready");
  expect(readFileSync((await reportFile(id))!.path, "latin1")).toBe("%PDF new");

  // The old one fails after the new one is done: the file stays.
  await db.update(report).set({ state: "waiting", attempts: 0 }).where(eq(report.id, id));
  const late = Promise.withResolvers<Buffer>();
  const third = makeReport(id, { render: () => late.promise });
  await making(1);
  await pendingReports(true);
  expect(await makeReport(id, { render: async () => Buffer.from("%PDF newer") })).toBe("ready");
  late.reject(new ReportError("report_timeout"));
  expect(await third).toBe("skipped");
  expect(readFileSync((await reportFile(id))!.path, "latin1")).toBe("%PDF newer");
  expect(files()).toEqual([`${id}.pdf`]);
}, 60_000);

it("fails in plain words without leaving a file, and is made again from the same figures", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const id = await draft();
  const fails: [Parameters<typeof makeReport>[1], string][] = [
    [{ freeBytes: async () => 5e8 }, "report_disk_full"],
    [{ render: async () => Promise.reject(new ReportError("report_timeout")) }, "report_timeout"],
    [{ render: async () => Promise.reject(Object.assign(new Error("write"), { code: "ENOSPC" })) }, "report_disk_full"],
    [{ render: async () => Promise.reject(new Error("Zimowa broke it")) }, "report_failed"],
  ];
  await approveReport(member, id, 1, "", queue);
  for (const [deps, error] of fails) {
    expect(await makeReport(id, deps)).toBe("failed");
    expect(await row(id)).toMatchObject({ state: "failed", error });
    expect(files()).toEqual([]);
    expect(await remakeReport(id, queue)).toEqual({ ok: true });
  }
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("Zimowa");
  vi.restoreAllMocks();

  const { frozen } = await row(id);
  await make(id);
  // A week later the file goes; the report stays.
  expect(await expireReports()).toBe(0);
  writeFileSync(join(dir, "reports", `${crypto.randomUUID()}.part`), "left behind");
  expect(await expireReports(new Date(Date.now() + 7 * 864e5 + 60_000))).toBe(1);
  expect([files(), await reportFile(id)]).toEqual([[], null]);
  expect(await row(id)).toMatchObject({ state: "expired", frozen });
  expect(await remakeReport(id, queue)).toEqual({ ok: true });
  expect(await make(id)).toBe("ready");
}, 60_000);

it("finds lost jobs, keeps the queue short and one report's length in bounds", async () => {
  const ids = await Promise.all(Array.from({ length: 6 }, () => draft()));
  const sent = await Promise.all(ids.map((id) => approveReport(member, id, 1, "", queue)));
  expect(sent.filter((r) => r.ok)).toHaveLength(5);
  expect(sent.find((r) => !r.ok)).toEqual({ ok: false, error: "report_busy" });
  await db.update(report).set({ state: "making" }).where(eq(report.id, queued[0]));
  // Every minute: only one that waits for a minute has lost its job.
  expect(await pendingReports(false)).toEqual([]);
  expect(await pendingReports(false, new Date(Date.now() + 61_000))).toHaveLength(4);
  expect(await pendingReports(true)).toHaveLength(5);

  const left = ids.find((id) => !queued.includes(id))!;
  expect(await saveComment(left, 1, "x".repeat(6001))).toEqual({ ok: false, error: "report_comment_long" });
  expect(await approveReport(member, left, 1, "a\n".repeat(61), queue)).toEqual({ ok: false, error: "report_comment_long" });
  expect(await saveComment("nope", 1, "")).toEqual({ ok: false, error: "not_found" });
});

it("puts the ads' own pictures in, made small, and an empty tile for what cannot be read", async () => {
  const webp = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=1200x900:duration=1:rate=1", "-frames:v", "1", "-f", "webp", "-"], { maxBuffer: 1e7 });
  await db.insert(adMedia).values({ adId: "9281", position: 0, bytes: webp, type: "image/webp" });
  await db.update(ad).set({ thumbnail: Buffer.from("not a picture"), thumbnailType: "image/png" }).where(eq(ad.id, "9282"));
  // Small and by every check of ours fine, but the library would read it as it is.
  const jpeg = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=90x60:duration=1:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]);
  await db.insert(ad).values({ id: "9283", adAccountId: "2801", campaignId: "281", name: "Reklama 3", status: "active", thumbnail: jpeg, thumbnailType: "image/jpeg" });
  const frozenAds = async (id: string) => (await row(id)).frozen.panel;
  const id = await draft({ template: "team" });
  const panel = await frozenAds(id);
  // Whatever the verdicts say of so few leads, both ads are shown.
  const shown = { ...panel.bestAds[0], id: "9281", name: "Reklama 1", campaign: "Zimowa", spend: 1, leads: 1, cpl: 1, verdict: "scale" as const };
  await db.update(report).set({ frozen: { ...(await row(id)).frozen, pictures: undefined, panel: { ...panel, bestAds: [shown, { ...shown, id: "9282" }, { ...shown, id: "9283" }], weakestAds: [] } } }).where(eq(report.id, id));
  await approveReport(member, id, 1, "", queue);
  let bytes = 0;
  const outcome = await makeReport(id, {
    render: async (data) => {
      bytes = data.bestAds[0].picture?.length ?? 0;
      expect(data.bestAds[1].picture).toBeNull();
      expect(imageSize(Buffer.from(data.bestAds[2].picture!), "image/jpeg")).toEqual({ width: 240, height: 240 });
      return renderReport(data, { thread });
    },
  });
  expect(outcome).toBe("ready");
  expect(bytes).toBeGreaterThan(500);
  expect(bytes).toBeLessThan(60_000);
  expect(readFileSync((await reportFile(id))!.path).toString("latin1").match(/\/Subtype \/Image/g)).toHaveLength(2);
  expect(files()).toEqual([`${id}.pdf`]);
}, 60_000);

it("shows the pictures of the draft, also when it is made again after the ads got others", async () => {
  const jpeg = (color: string) => execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `color=${color}:size=300x300:duration=1:rate=1`, "-frames:v", "1", "-f", "mjpeg", "-"]);
  await db.insert(adMedia).values([1, 2].map((n) => ({ adId: `928${n}`, position: 0, bytes: jpeg("red"), type: "image/jpeg" })));
  const id = await draft({ template: "team" });
  const { frozen } = await row(id);
  const drafted = frozen.pictures!;
  expect(Object.keys(drafted).length).toBeGreaterThan(0);
  await db.update(adMedia).set({ bytes: jpeg("blue") });
  await approveReport(member, id, 1, "", queue);
  const drawn = async () => {
    let shown: string[] = [];
    await makeReport(id, { render: async (data) => ((shown = [...data.bestAds, ...("weakestAds" in data ? data.weakestAds : [])].flatMap((a) => (a.picture ? [Buffer.from(a.picture).toString("base64")] : []))), renderReport(data, { thread })) });
    return shown;
  };
  const first = await drawn();
  expect(first).toEqual([...frozen.panel.bestAds, ...frozen.panel.weakestAds].map((a) => drafted[a.id]));
  rmSync((await reportFile(id))!.path);
  expect(await remakeReport(id, queue)).toEqual({ ok: true });
  expect(await drawn()).toEqual(first);
}, 60_000);

it("takes a whole PNG where no small copy can be made, and no other picture", async () => {
  const noise = execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "300x300", "-i", "-", "-f", "image2pipe", "-c:v", "png", "-"], { input: randomBytes(300 * 300 * 3), maxBuffer: 1e7 });
  expect(noise.length).toBeGreaterThan(150_000);
  const jpeg = execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=90x60:duration=1:rate=1", "-frames:v", "1", "-f", "mjpeg", "-"]);
  await db.update(ad).set({ thumbnail: noise, thumbnailType: "image/png" }).where(eq(ad.id, "9281"));
  await db.update(ad).set({ thumbnail: jpeg, thumbnailType: "image/jpeg" }).where(eq(ad.id, "9282"));
  const id = await draft({ template: "team" });
  const { panel } = (await row(id)).frozen;
  const shown = { ...panel.bestAds[0], id: "9281", name: "Reklama 1", campaign: "Zimowa", spend: 1, leads: 1, cpl: 1, verdict: "scale" as const };
  await db.update(report).set({ frozen: { ...(await row(id)).frozen, pictures: undefined, panel: { ...panel, bestAds: [shown, { ...shown, id: "9282" }], weakestAds: [] } } }).where(eq(report.id, id));
  await approveReport(member, id, 1, "", queue);
  // No tool is found on this path.
  vi.stubEnv("PATH", "/nowhere");
  let pictures: (number | undefined)[] = [];
  try {
    expect(await makeReport(id, { render: async (data) => {
      pictures = data.bestAds.map((a) => a.picture?.length);
      return renderReport(data, { thread });
    } })).toBe("ready");
  } finally {
    vi.unstubAllEnvs();
  }
  expect(pictures).toEqual([noise.length, undefined]);
}, 60_000);

it("keeps no large picture in a draft when no small copy can be made", async () => {
  const noise = execFileSync("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "500x400", "-i", "-", "-f", "image2pipe", "-c:v", "png", "-"], { input: randomBytes(500 * 400 * 3), maxBuffer: 1e7 });
  expect(noise.length).toBeGreaterThan(500_000);
  await db.update(ad).set({ thumbnail: noise, thumbnailType: "image/png" });
  vi.stubEnv("PATH", "/nowhere");
  try {
    expect((await row(await draft({ template: "team" }))).frozen.pictures).toEqual({});
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

it("keeps no result of a split whose results are of different kinds, and says so", async () => {
  const mixed: Breakdown = async (_, asked) => asked.dimension !== "age" ? breakdown!(_, asked) : ({ ok: true, fetchedAt: new Date(), breakdown: { resultType: "mixed", segments: [{ key: "35-44", spend: 300, impressions: 9, linkClicks: null, results: null }] } });
  const made = await createReport(member, request, { read, breakdown: mixed });
  if (!made.ok) throw new Error(made.error);
  expect((await row(made.id)).frozen).toMatchObject({ resultsMixed: ["age"], segments: { age: [{ results: null, costPerResult: null, enough: true }], gender: [{ results: 6, costPerResult: 50 }] } });
});

it("lists every member's reports, keeps the name of one who is gone, and deletes the file with the report", async () => {
  const made = await createReport(other, request, meta);
  const id = made.ok ? made.id : "";
  await approveReport(member, id, 1, "", queue);
  await make(id);
  await db.update(report).set({ createdById: null });
  expect(await listReports()).toMatchObject([{ id, author: "Olek", state: "ready", template: "client" }]);
  expect(await db.select({ name: user.name }).from(user).where(eq(user.id, other))).toEqual([{ name: "Olek" }]);
  expect(await deleteReport(member, id)).toEqual({ ok: true });
  expect([files(), await listReports(), await deleteReport(member, id)]).toEqual([[], [], { ok: false, error: "not_found" }]);
}, 60_000);
