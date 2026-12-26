import { randomUUID } from "node:crypto";
import { and, asc, eq, like, sql } from "drizzle-orm";
import { z } from "zod";
import { ad, adAccount, adChange, metaConnection } from "@/db/schema";
import { type Applied, byKey, changeAccess, type ChangeOutcome, type Connection, connectionColumns, finish, type Home, readError, recordChange, recordPreview, type Refused, refusalDetail, send, shownPreview, type Source, sourceOf, STALE, writeAuth, writeError } from "@/lib/ad-changes";
import { sameName } from "@/lib/ad-change-text";
import { canonical } from "@/lib/ad-edit-text";
import { removalsLeft } from "@/lib/ad-remove";
import { adsWrite } from "@/lib/ads-http";
import type { Outcome } from "@/lib/ads-types";
import { counted } from "@/lib/counted";
import { db } from "@/lib/db";
import { checkForm, type FormStatus, leadForm, type LeadForm, type LiveForm, type Lost, nativeFormBody, zernioFormBody } from "@/lib/lead-form";
import * as graph from "@/lib/meta-graph";
import type { ListedForm } from "@/lib/meta-graph";
import { allow } from "@/lib/rate-limit";
import { actorIsActive, type Allowed, type Result } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022: lead forms (Meta's Instant Forms) of the Pages that tracked ad accounts may advertise. A form belongs to a
// Page, not to an ad account, so a change to one is recorded under the first of these accounts.
// Meta has no way to change a form: one is created, and archived.

/** One way to a Page: natively with the Page's own token, which reads and changes its forms, through Zernio with the login. */
type Route = { page: { id: string; name: string }; writable: boolean; found: Home; source: Source };
type FormPage = { id: string; name: string; routes: Route[] };

const isId = z.string().regex(/^\d{1,32}$/);
export const formRef = z.strictObject({ pageId: isId, id: isId });
export type FormRef = z.infer<typeof formRef>;

/** Every Page the tracked accounts may advertise, and the codes of the connections that did not answer. */
async function reachedPages(): Promise<{ accounts: number; pages: FormPage[]; problems: string[] }> {
  const accounts = await db
    .select({ adAccountId: adAccount.id, currency: adAccount.currency, connection: connectionColumns })
    .from(adAccount)
    .innerJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.tracked, true))
    .orderBy(asc(metaConnection.kind), asc(adAccount.name));
  // Natively the Page tokens come with the connection, the Pages of an account with the account; Zernio names both at once.
  const tokens = new Map<string, Promise<Outcome<graph.PageToken[]>>>();
  const answers = await Promise.all(
    accounts.map(async ({ connection: columns, ...account }): Promise<{ routes: Route[] } | { error: string }> => {
      const connection = columns as Connection;
      const source = await sourceOf(connection);
      if (!source) return { error: "reconnect_required" };
      const route = { writable: changeAccess(connection) === "ok", found: { ...account, connection, campaignId: null } };
      if (source.kind === "zernio") {
        const pages = await zernio.adIdentities(source.key, source.accountId, account.adAccountId);
        return pages.ok ? { routes: pages.value.map(({ id, name }) => ({ ...route, page: { id, name }, source })) } : { error: readError(pages.error, source.kind) };
      }
      const listing = tokens.get(connection.id) ?? graph.listPages(source.credentials);
      tokens.set(connection.id, listing);
      const [pages, allowed] = await Promise.all([listing, graph.promotablePages(source.credentials, account.adAccountId)]);
      if (!pages.ok) return { error: readError(pages.error, source.kind) };
      if (!allowed.ok) return { error: readError(allowed.error, source.kind) };
      return { routes: pages.value.flatMap(({ id, name, token }) => (token && allowed.value.has(id) ? [{ ...route, page: { id, name }, source: { ...source, credentials: { ...source.credentials, token } } }] : [])) };
    }),
  );
  const pages = new Map<string, FormPage>();
  for (const answer of answers) {
    if ("error" in answer) continue;
    for (const route of answer.routes) {
      const page = pages.get(route.page.id) ?? { ...route.page, routes: [] };
      // Several ad accounts of one login reach the same Page the same way.
      if (!page.routes.some((r) => r.found.connection?.id === route.found.connection?.id)) page.routes.push(route);
      pages.set(page.id, page);
    }
  }
  for (const page of pages.values()) page.routes.sort((a, b) => Number(b.writable) - Number(a.writable));
  return { accounts: accounts.length, pages: [...pages.values()].sort((a, b) => a.name.localeCompare(b.name)), problems: [...new Set(answers.flatMap((a) => ("error" in a ? [a.error] : [])))] };
}

/** Asks a Page through its first way that works; the first refusal when none does. */
async function through<T>(routes: Route[], ask: (route: Route) => Promise<Outcome<T>>): Promise<{ route: Route; value: T } | { error: string }> {
  let refused: string | null = null;
  for (const route of routes) {
    const answer = await ask(route);
    if (answer.ok) return { route, value: answer.value };
    // Zernio's words for a Page its login was not granted.
    refused ??= answer.error.kind === "invalid" && answer.error.code.startsWith("zernio_invalid_field_value") ? "page_not_granted" : readError(answer.error, route.source.kind);
  }
  return { error: refused ?? "page_not_found" };
}
const formsOf = ({ source, page }: Route): Promise<Outcome<ListedForm[]>> =>
  source.kind === "native" ? graph.leadForms(source.credentials.appSecret, source.credentials.token, page.id) : zernio.pageLeadForms(source.key, source.accountId, page.id);

async function readForm({ source, page }: Route, id: string): Promise<Outcome<LiveForm>> {
  const form = source.kind === "native" ? await graph.readForm(source.credentials.appSecret, source.credentials.token, id) : await zernio.readForm(source.key, source.accountId, page.id, id);
  // A form of another Page is not this one's, whatever the token may read.
  return form.ok && form.value.pageId !== null && form.value.pageId !== page.id ? { ok: false, error: { kind: "invalid", code: "not_found" } } : form;
}

/** The ways to one Page a member named; for a change only those that may write. */
async function openPage(pageId: string, change = false): Promise<FormPage | { error: string }> {
  const { pages, problems } = await reachedPages();
  const page = pages.find((p) => p.id === pageId);
  if (!page) return { error: problems[0] ?? "page_not_found" };
  const routes = change ? page.routes.filter((r) => r.writable) : page.routes;
  return routes.length ? { ...page, routes } : { error: "write_not_allowed" };
}
async function openForm({ pageId, id }: FormRef, change = false) {
  const page = await openPage(pageId, change);
  return "error" in page ? page : through(page.routes, (route) => readForm(route, id));
}

// ---- The list and one form

export type FormRow = { id: string; name: string; status: FormStatus; created: string | null; pageId: string; pageName: string; leads: number; qualified: number; writable: boolean };
export type FormList = {
  accounts: number;
  pages: { id: string; name: string; writable: boolean }[];
  forms: FormRow[];
  /** Pages whose forms could not be read, and connections that did not answer at all. */
  unread: { page: string | null; error: string }[];
};

/** Our own leads of these forms: all that count, and how many of them were ever qualified. */
export async function formLeads(ids: string[]): Promise<Map<string, { leads: number; qualified: number }>> {
  if (!ids.length) return new Map();
  const { rows } = await db.execute<{ id: string; leads: number; qualified: number }>(sql`
    select l.form_id id, count(*)::int leads, count(*) filter (where l.qualified_at is not null)::int qualified
    from lead l
    where l.form_id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) and (l.organic or l.ad_account_id is not null) and ${counted}
    group by 1`);
  return new Map(rows.map(({ id, leads, qualified }) => [id, { leads, qualified }]));
}

/** At most 30 pages of live lists a minute for a member, so that reloading cannot use up Meta's limits. */
const livesLeft = (memberId: string) => allow(`forms-live:${memberId}`, 30, 60_000);

/** Every form of every reachable Page, read live, newest first, with our leads. */
export async function listForms(memberId: string): Promise<Result<FormList>> {
  if (!livesLeft(memberId)) return { ok: false, error: "rate_limited" };
  const { accounts, pages, problems } = await reachedPages();
  const read = await Promise.all(pages.map((page) => through(page.routes, formsOf)));
  const unread: FormList["unread"] = problems.map((error) => ({ page: null, error }));
  const forms = pages.flatMap((page, i) => {
    const answer = read[i];
    if ("error" in answer) {
      unread.push({ page: page.name, error: answer.error });
      return [];
    }
    return answer.value.map((form) => ({ ...form, page }));
  });
  const leads = await formLeads(forms.map((f) => f.id));
  return {
    ok: true,
    accounts,
    pages: pages.map(({ id, name, routes }) => ({ id, name, writable: routes[0].writable })),
    forms: forms
      .map(({ id, name, status, created, page }) => ({ id, name, status: status ?? "unknown", created: created ?? null, pageId: page.id, pageName: page.name, writable: page.routes[0].writable, ...(leads.get(id) ?? { leads: 0, qualified: 0 }) }))
      .sort((a, b) => (b.created ?? "").localeCompare(a.created ?? "")),
    unread,
  };
}

/** One form as the builder has it, read live, with what the builder has no place for. */
export async function loadForm(ref: FormRef): Promise<{ ok: true; form: LeadForm; lost: Lost[] } | Refused> {
  const opened = await openForm(ref);
  return "error" in opened ? { ok: false, error: opened.error } : { ok: true, form: opened.value.form, lost: opened.value.lost };
}

export type BuilderStart = {
  pages: { id: string; name: string }[];
  /** Why there is no Page to create a form on. */
  problem: string | null;
  copy: { pageId: string; form: LeadForm; lost: Lost[] } | null;
  /** Why the form to start from could not be read. */
  copyProblem: string | null;
};

/** What the builder opens with: the Pages a form can be created on, and the form to start from (its Page is found when it is not named). */
export async function loadBuilder(memberId: string, from: { id: string; pageId: string | null } | null): Promise<Result<BuilderStart>> {
  if (!livesLeft(memberId)) return { ok: false, error: "rate_limited" };
  const { accounts, pages, problems } = await reachedPages();
  const writable = pages.filter((p) => p.routes[0].writable).map(({ id, name }) => ({ id, name }));
  const start: BuilderStart = { pages: writable, problem: writable.length ? null : (problems[0] ?? (!accounts ? "not_tracked" : pages.length ? "write_not_allowed" : "no_pages")), copy: null, copyProblem: null };
  if (!from) return { ok: true, ...start };
  const candidates = pages.filter((p) => from.pageId === null || p.id === from.pageId);
  const page = candidates.length > 1 ? await pageOf(candidates, from.id) : candidates[0];
  const read = page && (await through(page.routes, (route) => readForm(route, from.id)));
  if (!read || "error" in read) return { ok: true, ...start, copyProblem: read && "error" in read ? read.error : "form_not_found" };
  return { ok: true, ...start, copy: { pageId: page.id, form: read.value.form, lost: read.value.lost } };
}

async function pageOf(pages: FormPage[], formId: string) {
  const read = await Promise.all(pages.map((page) => through(page.routes, formsOf)));
  return pages.find((_, i) => {
    const answer = read[i];
    return "value" in answer && answer.value.some((f) => f.id === formId);
  });
}

/** The privacy policy and the website of the Page's newest form, for the next one; empty when it has none. */
export async function pageDefaults(pageId: string): Promise<Result<{ privacy: LeadForm["privacy"] | null; website: string }>> {
  const page = await openPage(pageId);
  if ("error" in page) return { ok: false, error: page.error };
  const listed = await through(page.routes, formsOf);
  if ("error" in listed) return { ok: false, error: listed.error };
  const newest = listed.value.filter((f) => f.status !== "deleted").sort((a, b) => (b.created ?? "").localeCompare(a.created ?? ""))[0];
  const form = newest && (await readForm(listed.route, newest.id));
  if (!form?.ok) return { ok: true, privacy: null, website: "" };
  const { privacy, thankYou } = form.value.form;
  return { ok: true, privacy: privacy.url ? privacy : null, website: thankYou.website };
}

// ---- Creating

export const newForm = z.strictObject({ pageId: isId, form: leadForm });
/** What a member confirmed: the exact body for the way it was built for. */
type ShownForm = { source: Source["kind"]; pageId: string; body: Record<string, unknown> };
const formObject = (key: string) => `form:${key}`;
const createdId = (body: unknown) => z.object({ id: isId }).safeParse(body).data?.id ?? null;
// Meta refuses a second form of the same name on a Page; with another dash it is another name.
const named = (forms: ListedForm[], name: string) => {
  const plain = (value: string) => value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  return forms.find((f) => plain(f.name) === plain(name));
};

/**
 * Closes the creates whose server stopped before Meta answered, by what their Page has now: nothing else would, and the
 * history would call them "in progress" for ever. Nothing is sent again. A Page that cannot be read now is left for later.
 */
async function settleInterrupted() {
  const rows = await db
    .select()
    .from(adChange)
    .where(and(eq(adChange.state, "pending"), eq(adChange.objectType, "form"), eq(adChange.field, "create"), like(adChange.objectId, formObject("%")), sql`${adChange.requestedAt} < now() - ${STALE}::interval`));
  for (const row of rows) {
    const { page_id, pageId = page_id } = JSON.parse(row.after) as { page_id?: string; pageId?: string };
    const page = await openPage(String(pageId));
    const listed = "error" in page ? page : await through(page.routes, formsOf);
    if ("error" in listed && listed.error !== "page_not_found") continue;
    const made = ("value" in listed && named(listed.value, row.objectName ?? "")?.id) || null;
    const request = { type: "form" as const, id: row.objectId, field: "create" as const, after: row.after };
    // Its account may be tracked no more, and a form has no amounts: the row's own words are enough.
    const found: Home = { adAccountId: row.adAccountId, currency: "", connection: null, campaignId: null };
    await finish(row.id, made ? null : "form_unknown", made, null, { found, request, before: "", name: row.objectName ?? "", memberId: row.requestedBy });
  }
}

/** Checks a new form against its Page as Meta has it now and keeps exactly what would be sent, for 10 minutes. */
export async function previewForm(memberId: string, { pageId, form }: z.infer<typeof newForm>): Promise<{ ok: true; key: string; page: string } | Refused> {
  const checked = checkForm(form);
  if (!checked.ok) return { ok: false, error: "invalid" };
  await settleInterrupted();
  const page = await openPage(pageId, true);
  if ("error" in page) return { ok: false, error: page.error };
  const listed = await through(page.routes, formsOf);
  if ("error" in listed) return { ok: false, error: listed.error };
  if (named(listed.value, checked.form.name)) return { ok: false, error: "form_name_taken" };
  const { kind } = listed.route.source;
  const shown: ShownForm = { source: kind, pageId, body: kind === "native" ? nativeFormBody(checked.form, pageId) : zernioFormBody(checked.form, pageId) };
  const key = randomUUID();
  await recordPreview([{ key, field: "create", memberId, objectType: "form", objectId: formObject(key), value: JSON.stringify(shown), name: checked.form.name }]);
  return { ok: true, key, page: page.name };
}

/** Creates the form a member confirmed, once. */
export async function applyForm(memberId: string, key: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const id = formObject(key);
  const known = await byKey(key, { id, field: "create" }, memberId);
  if (known && (known.ok || known.error !== "change_in_progress")) return known;
  if (known) {
    await settleInterrupted();
    return (await byKey(key, { id, field: "create" }, memberId)) ?? known;
  }
  const preview = await shownPreview(key, "create", memberId, "form", id);
  if (!preview?.value) return { ok: false, error: "preview_expired" };
  const shown = JSON.parse(preview.value) as ShownForm;
  const name = preview.name ?? "";
  const page = await openPage(shown.pageId, true);
  if ("error" in page) return { ok: false, error: page.error };
  const listed = await through(page.routes, formsOf);
  if ("error" in listed) return { ok: false, error: listed.error };
  const { route } = listed;
  // The body is written for one of the two services: another way in needs another look.
  if (route.source.kind !== shown.source) return { ok: false, error: "preview_expired" };
  if (named(listed.value, name)) return { ok: false, error: "form_name_taken" };
  const { found, source } = route;
  const request = { type: "form" as const, id, field: "create" as const, after: JSON.stringify(shown.body) };
  const recorded = await recordChange(memberId, { found, source, key, request, before: "", name, currency: null }, allowed);
  if ("ok" in recorded) return recorded;

  const result = await adsWrite(recorded.id, writeAuth(source));
  let problem = writeError(source.kind, result, "create");
  let made = problem === null && result.ok ? createdId(result.body) : null;
  if (!made && (problem === null || problem.endsWith("_unavailable"))) {
    // The answer was lost, not necessarily the form: its name was free a moment ago, so one of that name is this one.
    const after = await formsOf(route);
    made = (after.ok && named(after.value, name)?.id) || null;
    problem = made ? null : "form_unknown";
  }
  await finish(recorded.id, problem, made, null, { found, request, before: "", name, memberId });
  if (problem === null) return { ok: true, readBack: made };
  const detail = problem === "form_refused" && result.ok ? refusalDetail(result.body) : undefined;
  return { ok: false, error: problem, ...(detail && { detail }) };
}

// ---- Archiving

export const archiveRequest = z.strictObject({ key: z.uuid(), id: isId, confirmName: z.string().max(500) });
type FormState = { page_id: string; status: FormStatus };
const stateOf = (page: string, { status }: LiveForm) => canonical({ page_id: page, status } satisfies FormState);

/** What archiving stops and what stays: our ads that open the form, and its leads here. */
export async function previewArchive(memberId: string, ref: FormRef): Promise<{ ok: true; key: string; name: string; ads: number; running: number; leads: number } | Refused> {
  const opened = await openForm(ref, true);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { name, status } = opened.value;
  if (status !== "active") return { ok: false, error: status === "archived" ? "form_archived" : "not_changeable" };
  const [[ads], leads] = await Promise.all([
    db
      .select({ all: sql<number>`count(*)::int`, running: sql<number>`(count(*) filter (where ${ad.status} = 'active'))::int` })
      .from(ad)
      .where(sql`${ad.creative}->>'leadFormId' = ${ref.id} and coalesce(${ad.ownStatus}, '') not in ('archived', 'deleted')`),
    formLeads([ref.id]),
  ]);
  const key = randomUUID();
  await recordPreview([{ key, field: "delete", memberId, objectType: "form", objectId: ref.id, value: stateOf(ref.pageId, opened.value), name }]);
  return { ok: true, key, name, ads: ads.all, running: ads.running, leads: leads.get(ref.id)?.leads ?? 0 };
}

/** Archives the form a member was shown, once its name was typed in. */
export async function applyArchive(memberId: string, { key, id, confirmName }: z.infer<typeof archiveRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const request = { type: "form" as const, id, field: "delete" as const, after: "archived" };
  const known = await byKey(key, request, memberId);
  if (known) return known;
  const shown = await shownPreview(key, "delete", memberId, "form", id);
  if (!shown?.value) return { ok: false, error: "preview_expired" };
  const before = shown.value;
  const name = shown.name ?? id;
  if (!sameName(confirmName, name)) return { ok: false, error: "name_mismatch" };
  const { page_id: pageId } = JSON.parse(before) as FormState;
  const opened = await openForm({ pageId, id }, true);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { route } = opened;
  const { found, source } = route;
  const recorded = await recordChange(memberId, { found, source, key, request, before, name, currency: null }, allowed, removalsLeft(memberId, key));
  if ("ok" in recorded) return recorded;
  const applied: Applied = {
    found,
    request,
    before,
    name,
    memberId,
    look: async () => {
      const live = await readForm(route, id);
      return live.ok ? { ok: true, value: { object: null, value: stateOf(pageId, live.value) } } : live;
    },
    reached: (value) => (JSON.parse(value) as FormState).status === "archived",
    stands: recorded.stands,
  };
  return send(recorded.id, source, applied);
}
