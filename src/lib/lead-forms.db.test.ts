import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, ad, adAccount, adChange, appSetting, changePreview, lead, metaConnection, notification } from "@/db/schema";
import { REMOVALS_PER_WINDOW } from "@/lib/ad-remove";
import { publishTargets } from "@/lib/ad-publish";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { answerInWords, formWords } from "@/lib/form-words";
import type { LeadForm } from "@/lib/lead-form";
import { proposeForm } from "@/lib/lead-form-proposal";
import { applyArchive, applyForm, formLeads, listForms, loadBuilder, loadForm, pageDefaults, previewArchive, previewForm } from "@/lib/lead-forms";
import { appsecretProof } from "@/lib/meta-graph";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";

// Feature 022, lead forms. These tests own the Meta tables; Meta and Zernio are one stubbed world of forms on Pages: the
// native token manages NATIVE_PAGE, the Zernio login ZERNIO_PAGE and (not granted) UNGRANTED.
const NATIVE = "4101";
const SECOND = "4103";
const ZERNIO = "4102";
const NATIVE_PAGE = "5101";
const ZERNIO_PAGE = "5102";
const UNGRANTED = "5103";
const appSecret = "a".repeat(32);
const pageToken = `EAAB${randomBytes(12).toString("hex")}`;
type Form = { page: string; name: string; status: string; created_time: string; [field: string]: unknown };
type Sent = { method: string; path: string; query: Record<string, string>; body: Record<string, unknown>; bearer: string; key: string | null };
let memberId: string;
let nativeId: string;
let forms: Map<string, Form>;
let sent: Sent[];
let answer: ((call: Sent) => Response | null) | null;
/** The Pages each native ad account may advertise; the token manages one more, a client's. */
let promoted: Record<string, string[]>;
const CLIENT_PAGE = "5104";
let next: number;

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const graphForm = (id: string) => {
  const { page, ...form } = forms.get(id) as Form;
  return { id, page_id: page, ...form };
};
const listed = (page: string) => [...forms].filter(([, f]) => f.page === page).map(([id, { name, status, created_time }]) => ({ id, name, status, created_time }));
function add(form: { page: string; name: string; [field: string]: unknown }) {
  const id = String(next++);
  forms.set(id, { status: "ACTIVE", created_time: `2026-12-0${(next % 9) + 1}T10:00:00+0000`, ...form } as Form);
  return id;
}

function meta(call: Sent): Response {
  const [, id, edge] = call.path.split("/");
  if (call.path === "/me/accounts") return json({ data: [{ id: NATIVE_PAGE, name: "Ogrody", access_token: pageToken }, { id: CLIENT_PAGE, name: "Klient", access_token: pageToken }] });
  if (edge === "promote_pages") return json({ data: promoted[id.slice(4)].map((page) => ({ id: page })) });
  // Everything about forms needs the Page's own token.
  if (call.bearer !== pageToken) return json({ error: { code: 190 } }, 400);
  if (call.method === "GET") return edge ? json({ data: listed(id) }) : forms.has(id) ? json(graphForm(id)) : json({ error: { code: 100, error_subcode: 33 } }, 400);
  expect(call.body.appsecret_proof).toBe(appsecretProof(pageToken, appSecret));
  const fields = call.body as Record<string, string>;
  if (edge) return json({ id: add({ page: id, name: fields.name, legal_content: { privacy_policy: JSON.parse(fields.privacy_policy) }, thank_you_page: JSON.parse(fields.thank_you_page) }) });
  forms.set(id, { ...(forms.get(id) as Form), status: fields.status });
  return json({ success: true });
}
function zernio(call: Sent): Response {
  const page = call.query.pageId;
  if (call.path.endsWith("/instagram-identities")) return json({ pages: [{ pageId: ZERNIO_PAGE, name: "Baseny" }, { pageId: UNGRANTED, name: "Cudza" }] });
  if (page === UNGRANTED) return json({ error: { code: "invalid_field_value", param: "pageId" } }, 400);
  if (call.method === "POST") return json({ id: add({ page: String(call.body.pageId), name: String(call.body.name) }), platform: "meta" }, 201);
  if (call.path.endsWith("/lead-forms")) return json({ data: listed(page), pagination: { nextCursor: null, hasMore: false } });
  const id = call.path.split("/")[2];
  if (forms.get(id)?.page !== page) return json({ error: { code: "resource_not_found" } }, 404);
  if (call.method === "GET") return json(graphForm(id));
  forms.set(id, { ...(forms.get(id) as Form), status: "ARCHIVED" });
  return json(null, 204);
}

const newForm = (change: Partial<LeadForm> = {}): LeadForm => ({
  name: "Wycena",
  locale: "PL_PL",
  higherIntent: false,
  intro: { headline: "", text: "" },
  contact: ["full_name", "phone_number"],
  questions: [{ text: "Kiedy zacząć?", kind: "choice", options: ["Teraz", "Wiosną"] }],
  privacy: { url: "https://ogrody.example/prywatnosc", text: "Polityka prywatności" },
  consents: { title: "", text: "", boxes: [] },
  thankYou: { headline: "Dziękujemy", text: "", button: "none", buttonText: "", website: "", phone: "" },
  ...change,
});

async function clean() {
  await db.execute(sql`delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio"));
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}
async function newMember() {
  const member = await createMember(`forms.${randomBytes(4).toString("hex")}@db-test.example`, "Forms Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  return member.userId;
}

beforeAll(async () => {
  await clean();
  nativeId = randomUUID();
  const zernioId = randomUUID();
  const secret = encryptSecret(JSON.stringify({ appSecret, token: "EAABtoken" }), `meta_connection:${nativeId}:secret`);
  await db.insert(metaConnection).values([
    { id: nativeId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true },
    { id: zernioId, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_1" },
  ]);
  await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
  const account = { status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true };
  await db.insert(adAccount).values([
    { id: NATIVE, name: "Konto Meta", ...account, connectionId: nativeId },
    { id: ZERNIO, name: "Konto Zernio", ...account, connectionId: zernioId },
    { id: SECOND, name: "Zimowe konto", ...account, connectionId: nativeId },
  ]);
});

beforeEach(async () => {
  // A member of their own for every test: the windows count what they did before.
  memberId = await newMember();
  await db.execute(sql`delete from lead; delete from ad`);
  await db.update(adAccount).set({ tracked: true });
  await db.update(metaConnection).set({ canWrite: true }).where(eq(metaConnection.id, nativeId));
  forms = new Map();
  promoted = { [NATIVE]: [NATIVE_PAGE], [SECOND]: [] };
  next = Date.now();
  sent = [];
  answer = null;
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const native = url.hostname === "graph.facebook.com";
    const headers = new Headers(init.headers);
    const text = String(init.body ?? "");
    const call: Sent = {
      method: init.method ?? "GET",
      path: url.pathname.replace(/^\/v[\d.]+/, ""),
      query: Object.fromEntries(url.searchParams),
      body: !text ? {} : native ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text),
      bearer: headers.get("authorization")?.replace("Bearer ", "") ?? "",
      key: headers.get("idempotency-key"),
    };
    if (call.method !== "GET") sent.push(call);
    return answer?.(call) ?? (native ? meta(call) : zernio(call));
  });
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await clean();
  await db.$client.end();
});

const rowOf = async (key: string) => (await db.select().from(adChange).where(eq(adChange.idempotencyKey, key)))[0];
const refusal = json.bind(null, { error: { message: "Invalid parameter", code: 100, error_user_title: "Cannot save", error_user_msg: "Bad <b>name</b>" } }, 400);
async function previewed(pageId: string, form = newForm(), member = memberId) {
  const preview = await previewForm(member, { pageId, form });
  if (!preview.ok) throw new Error(preview.error);
  return preview.key;
}
async function archiving(pageId: string, id: string) {
  const preview = await previewArchive(memberId, { pageId, id });
  if (!preview.ok) throw new Error(preview.error);
  return preview;
}

describe("the list", () => {
  it("has the forms of every Page the tracked accounts reach, newest first, with the leads that count", async () => {
    const [a, b] = [add({ page: NATIVE_PAGE, name: "A", created_time: "2026-12-01T10:00:00+0000" }), add({ page: ZERNIO_PAGE, name: "B", created_time: "2026-12-05T10:00:00+0000" })];
    forms.set("777", { page: "999", name: "Obcy", status: "ACTIVE", created_time: "2026-12-05T10:00:00+0000" });
    const row = (formId: string, more: Partial<typeof lead.$inferInsert> = {}) => ({ metaLeadId: randomBytes(8).toString("hex"), source: "native" as const, formId, createdTime: new Date(), organic: true, ...more });
    // Taken out of the statistics, or from an ad nobody knows yet: neither counts.
    await db.insert(lead).values([row(a), row(a, { qualifiedAt: new Date() }), row(a, { excludedAt: new Date() }), row(a, { organic: false })]);
    const list = await listForms(memberId);
    if (!list.ok) throw new Error(list.error);
    expect(list.forms.map((f) => [f.id, f.name, f.status, f.pageName, f.leads, f.qualified, f.writable])).toEqual([
      [b, "B", "active", "Baseny", 0, 0, true],
      [a, "A", "active", "Ogrody", 2, 1, true],
    ]);
    expect(list.forms[1].created).toBe("2026-12-01T10:00:00.000Z");
    expect(list.unread).toEqual([{ page: "Cudza", error: "page_not_granted" }]);
    expect(await formLeads([])).toEqual(new Map());
    // The Page's token never leaves the server.
    expect(JSON.stringify(list)).not.toContain(pageToken);

    await db.update(adAccount).set({ tracked: false }).where(sql`${adAccount.id} <> ${ZERNIO}`);
    const fewer = await listForms(memberId);
    expect(fewer.ok && fewer.forms.map((f) => f.name)).toEqual(["B"]);
    await db.update(adAccount).set({ tracked: false });
    expect(await listForms(memberId)).toEqual({ ok: true, accounts: 0, pages: [], forms: [], unread: [] });
  });

  it("natively has only the Pages a tracked account may advertise, and records a change under that account", async () => {
    const id = add({ page: CLIENT_PAGE, name: "Cudzy" });
    const list = await listForms(memberId);
    expect(list.ok && [list.pages.map((p) => p.name), list.forms]).toEqual([["Baseny", "Cudza", "Ogrody"], []]);
    expect(await loadForm({ pageId: CLIENT_PAGE, id })).toEqual({ ok: false, error: "page_not_found" });
    expect(await previewForm(memberId, { pageId: CLIENT_PAGE, form: newForm() })).toEqual({ ok: false, error: "page_not_found" });
    expect(await previewArchive(memberId, { pageId: CLIENT_PAGE, id })).toEqual({ ok: false, error: "page_not_found" });
    promoted[SECOND] = [CLIENT_PAGE];
    const key = await previewed(CLIENT_PAGE);
    expect(await applyForm(memberId, key)).toMatchObject({ ok: true });
    expect(await rowOf(key)).toMatchObject({ adAccountId: SECOND, state: "applied" });
    // An account whose Pages cannot be read opens none.
    answer = (call) => (call.path === `/act_${SECOND}/promote_pages` ? json({ error: { code: 200 } }, 403) : null);
    const less = await listForms(memberId);
    expect(less.ok && less.pages.map((p) => p.name)).toEqual(["Baseny", "Cudza", "Ogrody"]);
    expect(less.ok && less.unread).toContainEqual({ page: null, error: expect.any(String) });
  });

  it("shows the forms of a read-only connection and lets nobody change them", async () => {
    const id = add({ page: NATIVE_PAGE, name: "A" });
    await db.update(metaConnection).set({ canWrite: false }).where(eq(metaConnection.id, nativeId));
    const list = await listForms(memberId);
    expect(list.ok && list.forms).toMatchObject([{ id, writable: false }]);
    expect(await previewForm(memberId, { pageId: NATIVE_PAGE, form: newForm() })).toEqual({ ok: false, error: "write_not_allowed" });
    expect(await previewArchive(memberId, { pageId: NATIVE_PAGE, id })).toEqual({ ok: false, error: "write_not_allowed" });
  });
});

describe("creating", () => {
  it.each([
    ["natively with the Page's token", NATIVE_PAGE, NATIVE, `/${NATIVE_PAGE}/leadgen_forms`],
    ["through Zernio with its key", ZERNIO_PAGE, ZERNIO, "/accounts/zacc_1/lead-forms"],
  ])("writes once exactly what was shown, %s, and the wizard offers the form at once", async (_, pageId, account, path) => {
    const key = await previewed(pageId);
    expect(sent).toEqual([]);
    const made = await applyForm(memberId, key);
    expect(made).toMatchObject({ ok: true });
    expect(await applyForm(memberId, key)).toEqual(made);
    expect(sent.map((c) => [c.method, c.path])).toEqual([["POST", path]]);
    if (pageId === ZERNIO_PAGE) expect(sent[0]).toMatchObject({ key: `form:${key}`, body: { pageId, name: "Wycena", thankYouButtonType: "NONE" } });
    const id = made.ok ? (made.readBack as string) : "";
    expect(forms.get(id)).toMatchObject({ page: pageId, name: "Wycena" });

    const row = await rowOf(key);
    expect(row).toMatchObject({ objectType: "form", objectId: `form:${key}`, objectName: "Wycena", field: "create", before: "", state: "applied", readBack: id, adAccountId: account, campaignId: null, requestedBy: memberId });
    expect(row.after).not.toContain(pageToken);
    const [event] = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.actorId, memberId), eq(accountEvent.type, "ad_change_applied")));
    expect(event.detail).toBe(`form form:${key} Wycena · create`);
    expect(await db.select().from(notification).where(eq(notification.subjectId, row.id))).toHaveLength(1);

    add({ page: pageId, name: "Stary" });
    forms.set("888", { page: pageId, name: "Archiwalny", status: "ARCHIVED", created_time: "2026-01-01T10:00:00+0000" });
    const targets = await publishTargets(account);
    expect(targets.ok && targets.pages.find((p) => p.id === pageId)?.forms.map((f) => f.name)).toEqual(["Wycena", "Stary"]);
  });

  it("passes on why Meta refused, and the history says it failed", async () => {
    const key = await previewed(NATIVE_PAGE);
    answer = (call) => (call.method === "POST" ? refusal() : null);
    expect(await applyForm(memberId, key)).toEqual({ ok: false, error: "form_refused", detail: "Cannot save: Bad name" });
    expect(await rowOf(key)).toMatchObject({ state: "failed", errorCode: "form_refused", readBack: null });
    const other = await previewed(ZERNIO_PAGE);
    answer = (call) => (call.method === "POST" ? json({ error: { code: "ads_connection_read_only" } }, 403) : null);
    expect(await applyForm(memberId, other)).toEqual({ ok: false, error: "no_write_permission" });
  });

  it("finds a form whose answer was lost, and otherwise says that nobody knows", async () => {
    answer = (call) => {
      if (call.method !== "POST") return null;
      meta(call);
      return json({ error: { code: 2, is_transient: true } }, 500);
    };
    const found = await applyForm(memberId, await previewed(NATIVE_PAGE));
    expect(found).toEqual({ ok: true, readBack: [...forms.keys()][0] });
    answer = (call) => (call.method === "POST" ? json({ error: { code: 2 } }, 500) : null);
    const key = await previewed(NATIVE_PAGE, newForm({ name: "Inny" }));
    await db.update(adAccount).set({ syncRequestedAt: null });
    expect(await applyForm(memberId, key)).toEqual({ ok: false, error: "form_unknown" });
    const row = await rowOf(key);
    expect(row).toMatchObject({ state: "failed", errorCode: "form_unknown" });
    // The team hears of it, and the next sync is asked for.
    expect(await db.select({ channel: notification.channel }).from(notification).where(eq(notification.subjectId, row.id))).toEqual([{ channel: "email" }]);
    expect((await db.select({ at: adAccount.syncRequestedAt }).from(adAccount).where(eq(adAccount.id, row.adAccountId)))[0].at).not.toBeNull();
    expect(sent).toHaveLength(2);
  });

  it("closes a create the server did not live to finish, by what the Page has, and never sends it again", async () => {
    /** A create that stopped before its answer, ten minutes ago. */
    const interrupted = async (pageId: string, name: string, requestedAt = new Date(Date.now() - 600_000)) => {
      const key = randomUUID();
      const native = pageId === NATIVE_PAGE;
      await db.insert(adChange).values({ connectionId: native ? nativeId : randomUUID(), source: native ? "native" : "zernio", adAccountId: native ? NATIVE : ZERNIO, objectType: "form", objectId: `form:${key}`, objectName: name, field: "create", before: "", after: JSON.stringify(native ? { page_id: pageId } : { pageId }), requestedBy: memberId, requestedAt, idempotencyKey: key });
      return key;
    };
    const running = await interrupted(NATIVE_PAGE, "Trwa", new Date());
    expect(await applyForm(memberId, running)).toEqual({ ok: false, error: "change_in_progress" });
    expect((await rowOf(running)).state).toBe("pending");

    const made = add({ page: NATIVE_PAGE, name: "Powstał" });
    const key = await interrupted(NATIVE_PAGE, "Powstał");
    // Meta does not answer now either: still open.
    answer = (call) => (call.path.endsWith("/leadgen_forms") ? json({ error: { code: 2 } }, 500) : null);
    expect(await applyForm(memberId, key)).toEqual({ ok: false, error: "change_in_progress" });
    answer = null;
    expect(await applyForm(memberId, key)).toEqual({ ok: true, readBack: made });
    expect(await rowOf(key)).toMatchObject({ state: "applied", readBack: made });

    // Also without a retry: with the next form anybody makes.
    const lost = await interrupted(ZERNIO_PAGE, "Nie powstał");
    const gone = await interrupted("999", "Strona bez dostępu");
    await previewed(NATIVE_PAGE, newForm({ name: "Następny" }), await newMember());
    for (const k of [lost, gone]) expect(await rowOf(k)).toMatchObject({ state: "failed", errorCode: "form_unknown", readBack: null });
    expect(sent).toEqual([]);
    await db.update(adChange).set({ state: "failed", errorCode: "form_unknown" }).where(eq(adChange.idempotencyKey, running));
  });

  it("is neither created nor archived for a member who is not signed in any more", async () => {
    const signedOut = async () => false;
    expect(await applyForm(memberId, await previewed(NATIVE_PAGE), signedOut)).toEqual({ ok: false, error: "unauthorized" });
    const id = add({ page: NATIVE_PAGE, name: "Zima" });
    const { key } = await archiving(NATIVE_PAGE, id);
    expect(await applyArchive(memberId, { key, id, confirmName: "Zima" }, signedOut)).toEqual({ ok: false, error: "unauthorized" });
    expect(sent).toEqual([]);
    expect(await db.select().from(adChange).where(eq(adChange.requestedBy, memberId))).toEqual([]);
  });

  it("keeps the texts its leads carry only as keys", async () => {
    const consents = { title: "Zgody", text: "Zaznacz.", boxes: [{ text: "Zgadzam się na telefon.", required: true }] };
    const made = await applyForm(memberId, await previewed(ZERNIO_PAGE, newForm({ consents })));
    const words = await formWords(made.ok ? made.readBack : null);
    expect(words?.consents.get("zgadzam_sie_na_telefon")).toBe("Zgadzam się na telefon.");
    expect(answerInWords(words, { key: "kiedy_zaczac", question: "kiedy zaczac", answer: "wiosna" })).toEqual({ question: "Kiedy zacząć?", answer: "Wiosną" });
    expect([await formWords(null), await formWords("123")]).toEqual([null, null]);
    // A corrected copy whose consent has the same key: leads of the first form keep the text they were sent in with.
    const copy = await applyForm(memberId, await previewed(ZERNIO_PAGE, newForm({ name: "Wycena 2", consents: { ...consents, boxes: [{ text: "Zgadzam się na telefon!", required: false }] } })));
    const textOf = async (id: string | null) => (await formWords(id))?.consents.get("zgadzam_sie_na_telefon");
    expect([await textOf(made.ok ? made.readBack : null), await textOf(copy.ok ? copy.readBack : null)]).toEqual(["Zgadzam się na telefon.", "Zgadzam się na telefon!"]);
  });

  it("is only a member's: the database takes no form, and nothing else, created by autopilot", async () => {
    const values = { connectionId: nativeId, source: "native" as const, adAccountId: NATIVE, objectType: "form" as const, objectId: `form:${randomUUID()}`, objectName: "F", field: "create" as const, before: "", after: "{}", actor: "autopilot" as const, requestedBy: null };
    await expect(db.insert(adChange).values({ ...values, idempotencyKey: randomUUID() })).rejects.toMatchObject({ cause: { constraint: "ad_change_value_check" } });
  });

  it("refuses a foreign Page, a name in use and anything but the member's own fresh preview", async () => {
    add({ page: NATIVE_PAGE, name: "wycena" });
    expect(await previewForm(memberId, { pageId: "999", form: newForm() })).toEqual({ ok: false, error: "page_not_found" });
    expect(await previewForm(memberId, { pageId: UNGRANTED, form: newForm() })).toEqual({ ok: false, error: "page_not_granted" });
    expect(await previewForm(memberId, { pageId: NATIVE_PAGE, form: newForm() })).toEqual({ ok: false, error: "form_name_taken" });
    expect(await previewForm(memberId, { pageId: NATIVE_PAGE, form: newForm({ contact: [], questions: [] }) })).toEqual({ ok: false, error: "invalid" });
    const key = await previewed(NATIVE_PAGE, newForm({ name: "Druga" }));
    expect(await applyForm(await newMember(), key)).toEqual({ ok: false, error: "preview_expired" });
    // Somebody else took the name since the review.
    add({ page: NATIVE_PAGE, name: "Druga" });
    expect(await applyForm(memberId, key)).toEqual({ ok: false, error: "form_name_taken" });
    expect(await rowOf(key)).toBeUndefined();
    const late = await previewed(NATIVE_PAGE, newForm({ name: "Trzecia" }));
    await db.update(changePreview).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(changePreview.key, late));
    expect(await applyForm(memberId, late)).toEqual({ ok: false, error: "preview_expired" });
    expect(sent).toEqual([]);
  });
});

describe("starting from a form", () => {
  it("reads it from its Page, named or found, and never from another", async () => {
    const id = add({ page: ZERNIO_PAGE, name: "Baseny 2026", questions: [{ type: "EMAIL" }, { type: "DOB", label: "Urodziny" }], legal_content: { privacy_policy: { url: "https://baseny.example/p", link_text: "RODO" } } });
    const read = await loadForm({ pageId: ZERNIO_PAGE, id });
    expect(read).toMatchObject({ ok: true, form: { name: "Baseny 2026", contact: ["email"] }, lost: [{ code: "questions", detail: "Urodziny" }, { code: "language" }] });
    for (const pageId of [ZERNIO_PAGE, null]) expect(await loadBuilder(memberId, { id, pageId })).toMatchObject({ ok: true, copy: { pageId: ZERNIO_PAGE, form: { name: "Baseny 2026" } }, copyProblem: null });
    expect((await loadForm({ pageId: NATIVE_PAGE, id })).ok).toBe(false);
    expect(await loadBuilder(memberId, { id: "123", pageId: null })).toMatchObject({ copy: null, copyProblem: "form_not_found" });
    expect(await pageDefaults(ZERNIO_PAGE)).toEqual({ ok: true, privacy: { url: "https://baseny.example/p", text: "RODO" }, website: "" });
    expect(await pageDefaults(NATIVE_PAGE)).toEqual({ ok: true, privacy: null, website: "" });
  });

  it("natively refuses a form that Meta says is on another Page", async () => {
    const id = add({ page: "999", name: "Obcy" });
    expect((await loadForm({ pageId: NATIVE_PAGE, id })).ok).toBe(false);
    expect((await previewArchive(memberId, { pageId: NATIVE_PAGE, id })).ok).toBe(false);
    expect(sent).toEqual([]);
  });
});

describe("archiving", () => {
  it.each([
    ["natively", NATIVE_PAGE, (id: string) => ({ method: "POST", path: `/${id}`, body: { status: "ARCHIVED" }, bearer: pageToken })],
    ["through Zernio", ZERNIO_PAGE, (id: string) => ({ method: "DELETE", path: `/lead-forms/${id}`, query: { accountId: "zacc_1", pageId: ZERNIO_PAGE }, body: {} })],
  ])("says which ads stop and which leads stay, then archives once, %s", async (_, pageId, write) => {
    const id = add({ page: pageId, name: "Zima" });
    const creative = { leadFormId: id } as (typeof ad.$inferInsert)["creative"];
    await db.insert(ad).values([
      { id: "71", adAccountId: NATIVE, name: "On", status: "active", ownStatus: "active", creative },
      { id: "72", adAccountId: NATIVE, name: "Off", status: "paused", ownStatus: "paused", creative },
      { id: "73", adAccountId: NATIVE, name: "Gone", status: "other", ownStatus: "deleted", creative },
    ]);
    await db.insert(lead).values({ metaLeadId: randomBytes(8).toString("hex"), source: "native", formId: id, createdTime: new Date(), organic: true });
    const preview = await archiving(pageId, id);
    expect(preview).toMatchObject({ name: "Zima", ads: 2, running: 1, leads: 1 });
    const request = { key: preview.key, id, confirmName: "zima" };
    expect(await applyArchive(memberId, { ...request, confirmName: "lato" })).toEqual({ ok: false, error: "name_mismatch" });
    expect(await applyArchive(memberId, request)).toMatchObject({ ok: true });
    expect(await applyArchive(memberId, request)).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject(write(id));
    expect(forms.get(id)?.status).toBe("ARCHIVED");
    expect(await rowOf(preview.key)).toMatchObject({ objectType: "form", objectId: id, field: "delete", before: `{"page_id":"${pageId}","status":"active"}`, after: "archived", state: "applied" });
    expect(await previewArchive(memberId, { pageId, id })).toEqual({ ok: false, error: "form_archived" });
  });

  it("refuses what somebody else archived, what Meta refuses, and more than the limit of removals", async () => {
    const id = add({ page: NATIVE_PAGE, name: "Zima" });
    const first = await archiving(NATIVE_PAGE, id);
    answer = (call) => (call.method === "POST" ? refusal() : null);
    expect(await applyArchive(memberId, { key: first.key, id, confirmName: "Zima" })).toEqual({ ok: false, error: "remove_refused", detail: "Cannot save: Bad name" });
    answer = null;
    const second = await archiving(NATIVE_PAGE, id);
    forms.set(id, { ...(forms.get(id) as Form), status: "ARCHIVED" });
    expect(await applyArchive(memberId, { key: second.key, id, confirmName: "Zima" })).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(sent).toHaveLength(1);
    for (let n = 2; n <= REMOVALS_PER_WINDOW; n++) {
      const other = add({ page: NATIVE_PAGE, name: `F${n}` });
      const { key } = await archiving(NATIVE_PAGE, other);
      expect(await applyArchive(memberId, { key, id: other, confirmName: `F${n}` })).toEqual(n < REMOVALS_PER_WINDOW ? { ok: true, readBack: expect.any(String) } : { ok: false, error: "remove_limit" });
    }
  });

  it("is never written without the member's preview, and the database takes no other removal of a form", async () => {
    const values = { connectionId: nativeId, source: "native" as const, adAccountId: NATIVE, objectType: "form" as const, objectId: "6001", objectName: "F", field: "delete" as const, before: `{"page_id":"${NATIVE_PAGE}","status":"active"}`, after: "archived", requestedBy: memberId };
    const [row] = await db.insert(adChange).values({ ...values, idempotencyKey: randomUUID() }).returning({ id: adChange.id });
    await expect(adsWrite(row.id, { bearer: pageToken })).rejects.toThrow(ForbiddenCall);
    await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, row.id));
    for (const change of [{ after: "deleted" }, { before: "active" }, { actor: "autopilot" as const, requestedBy: null }]) await expect(db.insert(adChange).values({ ...values, ...change, idempotencyKey: randomUUID() })).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});

describe("the AI's proposal", () => {
  const input = { offer: "Ogrody pod klucz", locale: "PL_PL" as const, higherIntent: false };
  it("is asked with the offer only, metered as a form, and cut to Meta's limits", async () => {
    const asked: { purpose: string; user: string }[] = [];
    const data = { intro: { headline: "Ogród ".repeat(15).trim(), text: "Tekst" }, questions: [{ text: "Kiedy?", options: ["Teraz", "Potem"] }, { text: "Jaki?", options: ["Jeden"] }], thankYou: { headline: "Dzięki", text: "Oddzwonimy", button: "Zobacz" } };
    const result = await proposeForm(memberId, input, {
      ask: (async (request: { purpose: string; user: string; schema: { parse: (v: unknown) => unknown } }) => {
        asked.push(request);
        expect(() => request.schema.parse({ ...data, extra: 1 })).toThrow();
        return { ok: true, data: request.schema.parse(data), provider: "openrouter", model: "m", costUsd: 0 };
      }) as never,
    });
    expect(asked).toMatchObject([{ purpose: "form" }]);
    expect(asked[0].user).toContain("Ogrody pod klucz");
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.intro.headline.length).toBeLessThanOrEqual(60);
    expect(result.proposal.questions).toEqual([{ text: "Kiedy?", kind: "choice", options: ["Teraz", "Potem"] }, { text: "Jaki?", kind: "open", options: [] }]);
    expect(result.proposal.thankYou).toEqual({ headline: "Dzięki", text: "Oddzwonimy", buttonText: "Zobacz" });
  });

  it("says when no AI is set up", async () => {
    await db.execute(sql`delete from app_setting where name in ('runware', 'openrouter')`);
    expect(await proposeForm(memberId, input)).toEqual({ ok: false, error: "ai_not_configured" });
  });
});
