import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, ad, adMedia, report, REPORT_TEMPLATES, user } from "@/db/schema";
import { DAY_SUMS, sumsOf, videoAds } from "@/lib/ad-analysis";
import { gapOf } from "@/lib/ad-backfill";
import { breakdownFor } from "@/lib/ad-breakdowns";
import { scoreRules } from "@/lib/ad-scores";
import { analysisPanel, type PanelFigure, reachFigures } from "@/lib/analysis-panel";
import { db } from "@/lib/db";
import { queueReport } from "@/lib/jobs";
import { LOCALES } from "@/lib/locale";
import { freeSpace, hasRoom, recordingsDir, sizeOf } from "@/lib/media-files";
import { MIXED } from "@/lib/meta-insights";
import { knownPeriod, periodSums, readPeriod } from "@/lib/period-figures";
import { draftComment } from "@/lib/report/comment";
import { DIMENSIONS, type Frozen, frozenSegments, paragraphs, picturedAds, reportData } from "@/lib/report/figures";
import { MAX_COMMENT, MAX_PARAGRAPHS } from "@/lib/report/limits";
import { drawable } from "@/lib/report/picture";
import { renderReport, ReportError } from "@/lib/report/render";
import { reportBrand } from "@/lib/report-brand";
import { smallPicture } from "@/lib/small-picture";
import { delta, type Period, statsScopes } from "@/lib/stats";
import type { Result } from "@/lib/team";

// PDF reports (feature 028): a draft freezes the figures of one ad account and period, a member writes the comment and
// approves it, and the worker makes the file. Members share all of them.

const isId = (id: unknown): id is string => z.uuid().safeParse(id).success;
const notFound = { ok: false, error: "not_found" } as const;
/** Reports being made or waiting, for the whole team. */
const MAX_OPEN = 5;
const LISTED = 200;

// ---- The figures

/** What a report could not be given: Meta's live reads, and the days of the period before. */
export const MISSING = ["before", "reach", "reachBefore", ...DIMENSIONS] as const;
export type Missing = (typeof MISSING)[number];

type Deps = { read?: typeof readPeriod; breakdown?: typeof breakdownFor; now?: Date; again?: boolean };

/** ROAS of the purchases Meta counted; null while a day is not known or nothing was bought. */
async function purchaseRoas(accountId: string, period: Period) {
  const [gap, { rows }] = await Promise.all([
    gapOf(accountId, period),
    db.execute<Record<string, unknown>>(sql`with ${videoAds(accountId)} select ${DAY_SUMS} from ad_day d left join v on v.id = d.ad_id where d.ad_account_id = ${accountId} and d.day between ${period.since} and ${period.until}`),
  ]);
  const { purchaseValue, spend } = sumsOf(rows[0], "", !gap);
  return purchaseValue === null || spend <= 0 ? null : purchaseValue / spend;
}

/**
 * The figures of an account and period as a report keeps them. What Meta did not say, or is not stored, is named in
 * `missing`: the member decides whether to go on without it.
 */
export async function freeze(memberId: string, account: { id: string; name: string; currency: string; timeZone: string }, period: Period, deps: Deps = {}): Promise<Result<{ frozen: Frozen; missing: Missing[] }>> {
  const [read, breakdown] = [deps.read ?? readPeriod, deps.breakdown ?? breakdownFor];
  const rules = await scoreRules();
  // What moved the account is in the summary sentence; its long list is not printed.
  const panel = { ...(await analysisPanel(account, period, rules, deps.now)), changes: null };
  // Part of the spend under the name of the whole period would be a wrong number, not a missing one; the same for a list
  // that is empty only because it could not be read.
  // Of today alone nothing is known before the day's first sync (`notYet`): its zeros are no figures.
  if (panel.storedUntil || panel.summary.state === "notYet") return { ok: false, error: "report_stale" };
  if (!panel.whole.now) return { ok: false, error: "report_days" };
  if (panel.failed.length) return { ok: false, error: "report_unread" };
  if (panel.empty) return { ok: false, error: "report_empty" };
  const missing: Missing[] = [];
  if (!panel.whole.before) missing.push("before");
  // Meta counts whole days: a period that runs into today has nothing fair to be compared with, and nothing is missing.
  const compared = panel.whole.before && !panel.untilNow;
  const { again } = deps;
  const reach = async () => {
    if (await read(memberId, account.id, period, ["account"], { again })) return void missing.push("reach");
    if (compared && (await read(memberId, account.id, panel.previous, ["account"], { again }))) missing.push("reachBefore");
  };
  const resultsMixed: NonNullable<Frozen["resultsMixed"]> = [];
  const [, ...splits] = await Promise.all([
    reach(),
    ...DIMENSIONS.map(async (dimension) => {
      const answer = await breakdown(memberId, { adAccountId: account.id, level: "account", objectId: null, dimension, ...period });
      if (!answer.ok) missing.push(dimension);
      if (!answer.ok) return null;
      const mixed = answer.breakdown.resultType === MIXED;
      if (mixed) resultsMixed.push(dimension);
      return frozenSegments(answer.breakdown.segments, rules, mixed);
    }),
  ]);
  const [now, before, roasNow, roasBefore] = await Promise.all([
    knownPeriod(account.id, period, ["account"]),
    compared ? knownPeriod(account.id, panel.previous, ["account"]) : {},
    purchaseRoas(account.id, period),
    compared ? purchaseRoas(account.id, panel.previous) : null,
  ]);
  const figure = (value: number | null, previous: number | null): PanelFigure => ({ value, previous, change: delta(value, previous) });
  const ctr = (reads: typeof now) => {
    const { reach: people, uniqueOutboundClicks } = periodSums(reads.account?.[account.id]);
    return people && uniqueOutboundClicks !== null ? uniqueOutboundClicks / people : null;
  };
  return {
    ok: true,
    missing: MISSING.filter((part) => missing.includes(part)),
    frozen: { panel, live: { ...reachFigures(account.id, now, before), uniqueOutboundCtr: figure(ctr(now), ctr(before)), roasPurchases: figure(roasNow, roasBefore) }, segments: { placement: splits[0], age: splits[1], gender: splits[2] }, resultsMixed },
  };
}

// ---- Drafts

export const reportChoice = z.object({ template: z.enum(REPORT_TEMPLATES), locale: z.enum(LOCALES) });
type Choice = z.infer<typeof reportChoice>;
/** `without`: what the member was told is missing and goes on without. */
type Request = Choice & { accountId: string; period: Period; without: Missing[] };
type Drafted = Result<{ id: string }> | { ok: false; error: "report_missing"; missing: Missing[] };

async function figuresFor(memberId: string, { accountId, period, without }: Request, deps: Deps) {
  const account = (await statsScopes()).accounts.find((a) => a.id === accountId);
  if (!account) return { ok: false, error: "report_untracked" } as const;
  const made = await freeze(memberId, account, period, deps);
  if (!made.ok) return made;
  if (made.missing.some((part) => !without.includes(part))) return { ok: false, error: "report_missing", missing: made.missing } as const;
  return { ok: true, values: { adAccountId: account.id, accountName: account.name, ...period, frozen: { ...made.frozen, pictures: await picturesOf(picturedAds(made.frozen, "team")) } } } as const;
}

export async function createReport(memberId: string, request: Request, deps: Deps = {}): Promise<Drafted> {
  const figures = await figuresFor(memberId, request, deps);
  if (!figures.ok) return figures;
  const [member] = await db.select({ name: user.name }).from(user).where(eq(user.id, memberId));
  const [row] = await db.insert(report).values({ ...figures.values, template: request.template, locale: request.locale, createdById: memberId, author: member.name }).returning({ id: report.id });
  return { ok: true, id: row.id };
}

// A draft again: whoever approved it approved something else.
const undone = { state: "draft" as const, approvedAt: null, approvedById: null, error: null, madeAt: null, sizeBytes: null };

/** Changes what a report says, as long as nobody else changed it since `version`; the approval and the file go. */
async function change(id: string, version: number, values: Partial<typeof report.$inferInsert>): Promise<Result<{ id: string }>> {
  const [row] = await db
    .update(report)
    .set({ ...values, ...undone, version: sql`${report.version} + 1`, updatedAt: new Date() })
    .where(and(eq(report.id, id), eq(report.version, version)))
    .returning({ id: report.id });
  if (!row) return { ok: false, error: (await reportFor(id)) ? "report_changed" : "not_found" };
  await removeFiles([id]);
  return { ok: true, id };
}

/**
 * Another template, language, account or period. The figures are read again only for another account or period. A comment
 * written for the team or about another account goes: nobody else may read it.
 */
export async function changeReport(memberId: string, id: string, version: number, request: Request, deps: Deps = {}): Promise<Drafted> {
  const row = await reportFor(id);
  if (!row) return notFound;
  const { template, locale, accountId, period } = request;
  if (row.adAccountId === accountId && row.since === period.since && row.until === period.until) {
    return row.template === template && row.locale === locale ? { ok: true, id } : change(id, version, { template, locale, ...(row.template === "team" && template === "client" && { comment: "" }) });
  }
  const figures = await figuresFor(memberId, request, deps);
  return figures.ok ? change(id, version, { ...figures.values, template, locale, ...((row.adAccountId !== accountId || (row.template === "team" && template === "client")) && { comment: "" }) }) : figures;
}

/** The AI's draft for the report as it was at `version`; once somebody changed it, what was written for it is dropped. */
export async function draftFor(memberId: string, id: string, version: number, key: string, deps?: Parameters<typeof draftComment>[4]): Promise<Result<{ comment: string; version: number }>> {
  const row = await reportFor(id);
  if (!row) return notFound;
  if (row.version !== version) return { ok: false, error: "report_draft_stale" };
  const draft = await draftComment(memberId, row.frozen, row, key, deps);
  if (!draft.ok) return draft;
  return (await reportFor(id))?.version === version ? { ...draft, version } : { ok: false, error: "report_draft_stale" };
}

const commentProblem = (comment: string) => (comment.length > MAX_COMMENT || paragraphs(comment).length > MAX_PARAGRAPHS ? "report_comment_long" : null);

export async function saveComment(id: string, version: number, comment: string): Promise<Result<{ id: string }>> {
  if (!isId(id)) return notFound;
  const problem = commentProblem(comment);
  if (problem) return { ok: false, error: problem };
  return (await reportFor(id))?.comment === comment ? { ok: true, id } : change(id, version, { comment });
}

/** Puts a report in the queue unless the team already has `MAX_OPEN` there. */
async function enqueue(where: ReturnType<typeof and>, values: Partial<typeof report.$inferInsert>, approvedBy: string | null, queue: typeof queueReport): Promise<Result> {
  const sent = await db.transaction(async (tx): Promise<Result<{ id: string }>> => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('report_queue'))`);
    const open = await tx.$count(report, inArray(report.state, ["waiting", "making"]));
    if (open >= MAX_OPEN) return { ok: false, error: "report_busy" };
    const [row] = await tx.update(report).set({ ...values, state: "waiting", attempts: 0, error: null, updatedAt: new Date() }).where(where).returning();
    if (!row) return { ok: false, error: "report_changed" };
    if (approvedBy) await tx.insert(accountEvent).values({ type: "report_approved", actorId: approvedBy, detail: detailOf(row) });
    return { ok: true, id: row.id };
  });
  if (!sent.ok) return sent;
  await queue(sent.id);
  return { ok: true };
}
const detailOf = (row: Pick<typeof report.$inferSelect, "accountName" | "since" | "until" | "template">) => `${row.accountName.slice(0, 80)}, ${row.since} – ${row.until}, ${row.template}`;

/** A member's approval of exactly what they saw (`version`) with the comment as it stands in their field: the PDF is made. */
export async function approveReport(memberId: string, id: string, version: number, comment: string, queue = queueReport): Promise<Result> {
  if (!isId(id)) return notFound;
  const problem = commentProblem(comment);
  if (problem) return { ok: false, error: problem };
  return enqueue(and(eq(report.id, id), eq(report.version, version), eq(report.state, "draft")), { comment, version: version + 1, approvedAt: new Date(), approvedById: memberId }, memberId, queue);
}

/** The same report once more, from the frozen figures: after a failure, or when its file is gone. */
export async function remakeReport(id: string, queue = queueReport): Promise<Result> {
  if (!isId(id)) return notFound;
  const lost = !(await reportFile(id));
  return enqueue(and(eq(report.id, id), inArray(report.state, lost ? ["failed", "expired", "ready"] : ["failed", "expired"])), {}, null, queue);
}

export async function deleteReport(memberId: string, id: string): Promise<Result> {
  if (!isId(id)) return notFound;
  const gone = await db.transaction(async (tx) => {
    const [row] = await tx.delete(report).where(eq(report.id, id)).returning();
    if (row) await tx.insert(accountEvent).values({ type: "report_deleted", actorId: memberId, detail: detailOf(row) });
    return Boolean(row);
  });
  if (!gone) return notFound;
  await removeFiles([id]);
  return { ok: true };
}

// ---- What pages show

export async function reportFor(id: string) {
  return isId(id) ? ((await db.select().from(report).where(eq(report.id, id)))[0] ?? null) : null;
}

/** The newest reports; `lost`: ready, but its file is not on the volume any more. */
export async function listReports() {
  const rows = await db
    .select({ id: report.id, accountName: report.accountName, since: report.since, until: report.until, template: report.template, locale: report.locale, state: report.state, author: report.author, createdAt: report.createdAt, madeAt: report.madeAt })
    .from(report)
    .orderBy(desc(report.createdAt))
    .limit(LISTED);
  const files = new Set(await readdir(reportsDir()).catch(() => [] as string[]));
  return rows.map((r) => ({ ...r, lost: r.state === "ready" && !files.has(`${r.id}.pdf`) }));
}

/** Letters any system keeps in a file name. */
const plain = (text: string) =>
  text
    .replace(/[łŁ]/g, "l")
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_-]+/g, "-")
    .slice(0, 60)
    .toLowerCase();

/** The finished file and the name it is saved under. */
export async function reportFile(id: string) {
  const row = await reportFor(id);
  if (row?.state !== "ready") return null;
  const path = pdfPath(id);
  const size = await sizeOf(path);
  if (size === undefined) return null;
  return { path, size, mime: "application/pdf", name: `${[row.locale === "pl" ? "raport" : "report", row.template === "team" && (row.locale === "pl" ? "zespol" : "team"), plain(row.accountName), row.since, row.until].filter(Boolean).join("-")}.pdf` };
}

// ---- Making (worker, queue `reports`)

const reportsDir = () => join(recordingsDir(), "reports");
const pdfPath = (id: string) => join(reportsDir(), `${id}.pdf`);
/** Everything of these reports, also what an attempt left behind. */
async function removeFiles(ids: string[]) {
  const names = await readdir(reportsDir()).catch(() => [] as string[]);
  await Promise.all(names.filter((name) => ids.includes(name.split(".")[0])).map((name) => rm(join(reportsDir(), name), { force: true })));
}

/** More than a report ever takes, with its pictures. */
const ROOM = 20 * 1024 ** 2;
const SMALL = 150_000;
/** What a picture that could not be made small may weigh: up to 12 of them stay in the report's row. */
const LARGEST = 500_000;

/** An ad's picture from our own tables as a small JPEG, or a whole PNG as it is when it is small, or when no small copy can be made and it is not over `LARGEST`; none when it cannot be read. */
async function pictureOf(adId: string): Promise<Uint8Array | null> {
  const [row] = await db.select({ small: adMedia.small, media: adMedia.bytes, thumbnail: ad.thumbnail }).from(ad).leftJoin(adMedia, and(eq(adMedia.adId, ad.id), eq(adMedia.position, 0))).where(eq(ad.id, adId));
  const bytes = row?.small ?? row?.media ?? row?.thumbnail;
  if (!bytes) return null;
  // A JPEG is always written anew: a damaged one can pass every check of ours and still end the PDF.
  const whole = drawable(bytes)?.format === "png" ? bytes : null;
  if (whole && bytes.length <= SMALL) return whole;
  // A report without a picture is better than none.
  return (await smallPicture(bytes).catch(() => null)) ?? (bytes.length <= LARGEST ? whole : null);
}

async function picturesOf(adIds: string[]) {
  const pictures: Record<string, string> = {};
  for (const adId of adIds) {
    const picture = await pictureOf(adId);
    if (picture) pictures[adId] = Buffer.from(picture).toString("base64");
  }
  return pictures;
}

/** Why a report was not made, as the member reads it. */
const failureOf = (error: unknown) => (error instanceof ReportError ? error.code : (error as NodeJS.ErrnoException | null)?.code === "ENOSPC" ? "report_disk_full" : "report_failed");

/** Makes one waiting report; what changed or was deleted meanwhile leaves no file. */
export async function makeReport(id: string, deps: { render?: typeof renderReport; freeBytes?: typeof freeSpace } = {}): Promise<"ready" | "failed" | "skipped"> {
  const [row] = isId(id) ? await db.update(report).set({ state: "making", attempts: sql`${report.attempts} + 1`, updatedAt: new Date() }).where(and(eq(report.id, id), eq(report.state, "waiting"))).returning() : [];
  if (!row) return "skipped";
  const mine = and(eq(report.id, id), eq(report.state, "making"), eq(report.version, row.version), eq(report.attempts, row.attempts));
  // Of this attempt alone: when a new worker starts, the old one may still be drawing the same report.
  const work = join(reportsDir(), `${id}.${row.version}-${row.attempts}`);
  const part = `${work}.part`;
  try {
    await mkdir(reportsDir(), { recursive: true });
    if (!hasRoom(await (deps.freeBytes ?? freeSpace)(), ROOM)) throw Object.assign(new Error("no room"), { code: "ENOSPC" });
    const pictures = row.frozen.pictures ?? (await picturesOf(picturedAds(row.frozen, row.template)));
    const { logo, color } = await reportBrand();
    const pdf = await (deps.render ?? renderReport)(reportData({ ...row.frozen, pictures }, row, { logo: logo?.data ?? null, color }));
    await writeFile(part, pdf);
    const kept = await db.transaction(async (tx) => {
      const [done] = await tx.update(report).set({ state: "ready", madeAt: new Date(), sizeBytes: pdf.length, updatedAt: new Date() }).where(mine).returning({ id: report.id });
      // Inside: a member who changes it now waits, and then removes the file.
      if (done) await rename(part, pdfPath(id));
      return Boolean(done);
    });
    if (!kept) await rm(part, { force: true });
    return kept ? "ready" : "skipped";
  } catch (error) {
    await rm(part, { force: true });
    const code = failureOf(error);
    // The cause names no ad and no account; which kind it was is all a log needs.
    if (code === "report_failed") console.error(`report not made (${error instanceof ReportError && error.cause instanceof Error ? error.cause.name : error instanceof Error ? error.name : "error"})`);
    const [failed] = await db.update(report).set({ state: "failed", error: code, updatedAt: new Date() }).where(mine).returning({ id: report.id });
    return failed ? "failed" : "skipped";
  }
}

const MINUTE = 60_000;

/** One that ended the worker this many times would end it at every start. */
const MAX_ATTEMPTS = 2;

/**
 * Reports whose job was lost. `started`: the worker has just started, so nobody is making the ones that say so, and all
 * that wait are sent; later only one that says so for 15 minutes was left behind, and one that waits for a minute.
 */
export async function pendingReports(started: boolean, now = new Date()): Promise<string[]> {
  const before = (minutes: number) => (started ? undefined : lt(report.updatedAt, new Date(now.getTime() - minutes * MINUTE)));
  const left = and(eq(report.state, "making"), before(15));
  await db.update(report).set({ state: "failed", error: "report_failed", updatedAt: now }).where(and(left, gte(report.attempts, MAX_ATTEMPTS)));
  const again = await db.update(report).set({ state: "waiting" }).where(left).returning({ id: report.id });
  const waiting = await db.select({ id: report.id }).from(report).where(and(eq(report.state, "waiting"), before(1))).orderBy(report.updatedAt);
  return [...new Set([...waiting, ...again].map((r) => r.id))];
}

/** Worker (daily): removes files made over 7 days ago, whose figures stay, and files no report has. Returns how many reports lost theirs. */
export async function expireReports(now = new Date()): Promise<number> {
  const gone = await db
    .update(report)
    .set({ state: "expired", updatedAt: now })
    .where(and(eq(report.state, "ready"), lt(report.madeAt, new Date(now.getTime() - 7 * 24 * 60 * MINUTE))))
    .returning({ id: report.id });
  await removeFiles(gone.map((r) => r.id));
  const files = (await readdir(reportsDir()).catch(() => [] as string[])).filter((name) => isId(name.split(".")[0]));
  const ready = new Set((await db.select({ id: report.id }).from(report).where(eq(report.state, "ready"))).map((r) => `${r.id}.pdf`));
  for (const name of files) {
    const path = join(reportsDir(), name);
    if (!ready.has(name) && ((await stat(path).catch(() => null))?.mtimeMs ?? Infinity) < now.getTime() - 60 * MINUTE) await rm(path, { force: true });
  }
  return gone.length;
}
