import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accountEvent, ad, adAccount, adChange, adset, appSetting, campaign, changePreview, lead, metaConnection, notification, session } from "@/db/schema";
import { applyAutopilotChange, type AutopilotChange, applyBulkStatus, applyChange, previewBulkStatus, previewChange } from "@/lib/ad-changes";
import { applyCopy, COPIED_PER_WINDOW, MAX_COPY, previewCopy, remember } from "@/lib/ad-copy";
import { applyEdit, loadEdit, previewEdit, searchPlaces } from "@/lib/ad-edit";
import type { EditValues } from "@/lib/ad-edit-text";
import { applyRemove, previewRemove, REMOVALS_PER_WINDOW } from "@/lib/ad-remove";
import { adsWrite, ForbiddenCall } from "@/lib/ads-http";
import { db } from "@/lib/db";
import { sendPendingNotifications } from "@/lib/notifications";
import { encryptSecret } from "@/lib/secrets";
import { createMember, deactivateMember, reactivateMember, stillSignedIn } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

// Feature 022, slices B and C. These tests own the Meta tables; Meta and Zernio are one stubbed world of campaigns, ad
// sets and ads (`world`) that answers live reads and takes writes; every write and check is kept in `sent`.
const NATIVE = "4101";
const ZERNIO = "4102";
type Node = { kind: "campaign" | "adset" | "ad"; account: string; parent?: string; [field: string]: unknown };
type Sent = { method: string; path: string; body: Record<string, unknown> };
let memberId: string;
let nativeId: string;
let zernioId: string;
let world: Map<string, Node>;
let sent: Sent[];
let answer: ((call: Sent) => Response | null) | null;
let zernioCurrency: string;
let next: number;

const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refused = (message = "Budget too low") => json({ error: { message: "Invalid parameter", type: "OAuthException", code: 100, error_user_title: "Cannot save", error_user_msg: `<b>${message}</b>` } }, 400);
const TARGETING = { age_min: 25, age_max: 45, geo_locations: { countries: ["PL"], cities: [{ key: "1", name: "Poznań", radius: 25, distance_unit: "mile" }], location_types: ["home", "recent"] }, excluded_custom_audiences: [{ id: "77" }], flexible_spec: [{ interests: [{ id: "6", name: "Garden" }] }] };

const inside = (id: string, kind: Node["kind"]) => [...world].filter(([, n]) => n.kind === kind && (n.parent === id || (n.parent && world.get(n.parent)?.parent === id)));
/** One object as Graph's `/{id}` answers it, whatever fields are asked for. */
function graphNode(id: string): Record<string, unknown> | null {
  const node = world.get(id);
  if (!node) return null;
  const { kind, account, parent, ...fields } = node;
  const campaignId = kind === "adset" ? parent : kind === "ad" && parent ? world.get(parent)?.parent : undefined;
  const child = ([childId, n]: [string, Node]) => ({ id: childId, status: n.status, ...(n.kind === "ad" ? { adset_id: n.parent } : { daily_budget: n.daily_budget, lifetime_budget: n.lifetime_budget, budget_remaining: n.budget_remaining, end_time: n.end_time }) });
  const above = kind === "adset" && parent ? world.get(parent) : undefined;
  return {
    id,
    account_id: account,
    effective_status: fields.status,
    ...(campaignId && { campaign_id: campaignId }),
    ...fields,
    ...(kind === "campaign" && { adsets: { data: inside(id, "adset").map(child) } }),
    ...(kind !== "ad" && { ads: { data: inside(id, "ad").map(child) } }),
    ...(above && { campaign: { id: parent, name: above.name, bid_strategy: above.bid_strategy, daily_budget: above.daily_budget } }),
  };
}
function copyNode(id: string, more: Partial<Node>): string {
  const copy = `99${String(next++).padStart(6, "0")}`;
  world.set(copy, { ...(world.get(id) as Node), ...more, status: "PAUSED" });
  return copy;
}

function meta(call: Sent): Response {
  const [, id, edge] = call.path.split("/");
  if (id === "search") return json({ data: [{ key: "2657001", name: "Poznań", type: "city", country_code: "PL", region: "Wielkopolskie" }, { key: "PL", name: "Polska", type: "country" }] });
  if (call.method === "GET") return json(graphNode(id) ?? { error: { code: 100, error_subcode: 33 } }, world.has(id) ? 200 : 400);
  const { appsecret_proof, execution_options, ...fields } = call.body;
  expect(appsecret_proof).toMatch(/^[0-9a-f]{64}$/);
  if (String(fields.name ?? "").includes("refuse")) return refused();
  if (execution_options) return json({ success: true });
  const node = world.get(id) as Node;
  if (edge === "copies") {
    const copy = copyNode(id, node.kind === "ad" ? { parent: (fields.adset_id as string | undefined) ?? node.parent } : node.kind === "adset" ? { parent: (fields.campaign_id as string | undefined) ?? node.parent } : {});
    return json({ [`copied_${node.kind}_id`]: copy });
  }
  world.set(id, { ...node, ...fields, ...(fields.targeting ? { targeting: JSON.parse(String(fields.targeting)) } : {}) });
  return json({ success: true });
}

function zernio(call: Sent): Response {
  const [, list, id, edge] = call.path.split("/");
  if (list === "ad-accounts") return json({ platformAdAccountId: `act_${ZERNIO}`, currency: zernioCurrency });
  if (list === "jobs") {
    const kind = { campaign: "copiedCampaignId", adset: "copiedAdSetId", ad: "copiedAdId" }[world.get(id)?.kind ?? "ad"];
    return json({ id, status: "succeeded", result: { [kind]: id, discovery: "triggered" }, errors: [] });
  }
  if (call.method === "GET") {
    const node = graphNode(id);
    if (!node) return json({ error: { code: "resource_not_found" } }, 404);
    return edge === "live-status" ? json({ configuredStatus: node.status, platformStatus: node.status, statusReadAt: "now" }) : json({ platformFields: node, platformAdAccountId: `act_${ZERNIO}` });
  }
  const { name, status, bidStrategy, bidAmount, rawTargeting } = call.body;
  if (edge === "validations") return String(name ?? "").includes("refuse") ? json({ error: { code: "platform_api_error", message: "Refused", details: { platformError: { error_user_msg: "Meta says no" } } } }, 400) : json({ validateOnly: true });
  if (edge === "copies") {
    const copy = copyNode(id, { name: `${world.get(id)?.name}${call.body.renameSuffix ?? ""}` });
    return json({ id: copy, status: "queued", result: null }, 202);
  }
  const node = world.get(id) as Node;
  if (call.method === "DELETE") world.set(id, { ...node, status: "DELETED" });
  else world.set(id, { ...node, ...(name ? { name } : {}), ...(status ? { status: String(status).toUpperCase() } : {}), ...(bidStrategy ? { bid_strategy: bidStrategy } : {}), ...(bidAmount ? { bid_amount: Number(bidAmount) * 100 } : {}), ...(rawTargeting ? { targeting: rawTargeting } : {}) });
  return call.method === "DELETE" ? json(null, 204) : json({ id });
}

async function clean() {
  await db.execute(sql`delete from lead; delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio"));
  await db.delete(notification).where(eq(notification.kind, "ad_change"));
}
async function newMember() {
  const member = await createMember(`edit.${randomBytes(4).toString("hex")}@db-test.example`, "Edit Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  return member.userId;
}

beforeAll(async () => {
  await clean();
  [nativeId, zernioId] = [randomUUID(), randomUUID()];
  const secret = encryptSecret(JSON.stringify({ appSecret: "a".repeat(32), token: "EAABtoken" }), `meta_connection:${nativeId}:secret`);
  await db.insert(metaConnection).values([
    { id: nativeId, kind: "native", label: "Meta app", appId: "1234567890", secret, canWrite: true },
    { id: zernioId, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_1" },
  ]);
  await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
  const account = { status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true };
  await db.insert(adAccount).values([
    { id: NATIVE, name: "Konto Meta", ...account, connectionId: nativeId },
    { id: ZERNIO, name: "Konto Zernio", ...account, connectionId: zernioId },
  ]);
});

beforeEach(async () => {
  // A member of their own for every test: the windows count what they did before.
  memberId = await newMember();
  await db.execute(sql`delete from lead; delete from adset; delete from ad; delete from campaign`);
  await db.update(adAccount).set({ tracked: true, syncRequestedAt: null });
  world = new Map();
  sent = [];
  answer = null;
  zernioCurrency = "PLN";
  next = 1;
  // One campaign on each account (1… native, 2… Zernio): two ad sets, three ads.
  for (const [n, account] of [["1", NATIVE], ["2", ZERNIO]]) {
    world.set(`${n}00`, { kind: "campaign", account, name: "Zima", status: "ACTIVE", daily_budget: "0" });
    for (const s of ["1", "2"]) world.set(`${n}0${s}`, { kind: "adset", account, parent: `${n}00`, name: `Zestaw ${s}`, status: "ACTIVE", daily_budget: "5000", bid_strategy: "LOWEST_COST_WITHOUT_CAP", start_time: "2026-11-01T00:00:00+0100", targeting: TARGETING });
    for (const [a, s] of [["1", "1"], ["2", "1"], ["3", "2"]]) world.set(`${n}1${a}`, { kind: "ad", account, parent: `${n}0${s}`, name: `Reklama ${a}`, status: "ACTIVE" });
    await db.insert(campaign).values({ id: `${n}00`, adAccountId: account, name: "Zima", status: "active", objective: "OUTCOME_LEADS" });
    await db.insert(adset).values(["1", "2"].map((s) => ({ id: `${n}0${s}`, campaignId: `${n}00`, adAccountId: account, name: `Zestaw ${s}`, ownStatus: "active" as const, dailyBudget: "50.00" })));
    await db.insert(ad).values([["1", "1"], ["2", "1"], ["3", "2"]].map(([a, s]) => ({ id: `${n}1${a}`, adAccountId: account, campaignId: `${n}00`, adsetId: `${n}0${s}`, name: `Reklama ${a}`, ownStatus: "active" as const })));
  }
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const native = url.hostname === "graph.facebook.com";
    const method = init.method ?? "GET";
    const text = String(init.body ?? "");
    const call = { method, path: url.pathname.replace(/^\/v[\d.]+/, ""), body: !text ? {} : native ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text) };
    if (method !== "GET") sent.push(call);
    return answer?.(call) ?? (native ? meta(call) : zernio(call));
  });
});

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await clean();
  await db.$client.end();
});

const set = (id: string, more: Partial<Node>) => world.set(id, { ...(world.get(id) as Node), ...more });
const rowOf = async (key: string) => (await db.select().from(adChange).where(eq(adChange.idempotencyKey, key)))[0];
const expire = (key: string) => db.update(changePreview).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(changePreview.key, key));
/** The writes that really change something, without the proof. */
const writes = () => sent.filter((c) => !c.body.execution_options && !c.path.endsWith("/validations")).map((c) => ({ path: `${c.method} ${c.path}`, body: Object.fromEntries(Object.entries(c.body).filter(([k]) => k !== "appsecret_proof")) }));

async function editOf(target: { type: "campaign" | "adset"; id: string }, change: (values: EditValues) => Partial<EditValues>, member = memberId) {
  const loaded = await loadEdit(member, target);
  if (!loaded.ok) throw new Error(loaded.error);
  const { values } = loaded.form;
  const preview = await previewEdit(member, target, { ...values, ...change(values) });
  if (!preview.ok) throw new Error(preview.error);
  return { ...preview, request: { key: preview.key, ...target } };
}
const audienceOf = (values: EditValues) => values.audience as NonNullable<EditValues["audience"]>;

describe("editing", () => {
  it("checks with Meta, then writes once exactly what was shown, and keeps the history, our copy and the team informed", async () => {
    const edit = await editOf({ type: "adset", id: "101" }, (v) => ({ name: "Poznań 25-55", audience: { ...audienceOf(v), ageMax: 55 }, bid: { strategy: "COST_CAP", amount: "12,5", roas: null } }));
    expect(edit).toMatchObject({ name: "Zestaw 1", learning: true, changes: [{ field: "name", before: "Zestaw 1", after: "Poznań 25-55" }, { field: "bid" }, { field: "age", before: [25, 45], after: [25, 55] }] });
    expect(sent.map((c) => c.body.execution_options)).toEqual(['["validate_only"]']);
    expect(writes()).toEqual([]);

    expect(await applyEdit(memberId, edit.request)).toMatchObject({ ok: true });
    const targeting = { ...TARGETING, age_max: 55 };
    expect(writes()).toEqual([{ path: "POST /101", body: { name: "Poznań 25-55", bid_strategy: "COST_CAP", bid_amount: "1250", targeting: expect.any(String) } }]);
    expect(JSON.parse(String(writes()[0].body.targeting))).toEqual(targeting);
    // What was checked is what was written.
    expect(sent[0].body).toEqual({ ...sent[1].body, execution_options: '["validate_only"]' });

    const row = await rowOf(edit.key);
    expect(row).toMatchObject({ field: "edit", state: "applied", currency: "PLN", objectId: "101", campaignId: "100", requestedBy: memberId });
    expect(JSON.parse(row.after)).toMatchObject({ name: "Poznań 25-55", targeting });
    expect((await db.select({ name: adset.name }).from(adset).where(eq(adset.id, "101")))[0].name).toBe("Poznań 25-55");
    const [event] = await db.select({ detail: accountEvent.detail }).from(accountEvent).where(and(eq(accountEvent.actorId, memberId), eq(accountEvent.type, "ad_change_applied")));
    expect(event.detail).toBe("adset 101 Zestaw 1 · edit: name, bid, age");
    expect(await db.select().from(notification).where(eq(notification.subjectId, row.id))).toHaveLength(1);
    // A second click: the stored outcome, no second write.
    expect(await applyEdit(memberId, edit.request)).toMatchObject({ ok: true });
    expect(writes()).toHaveLength(1);
  });

  it("is confirmed only through the service it was shown for", async () => {
    const edit = await editOf({ type: "adset", id: "101" }, () => ({ name: "Inna" }));
    await db.update(adAccount).set({ connectionId: zernioId }).where(eq(adAccount.id, NATIVE));
    expect(await applyEdit(memberId, edit.request)).toEqual({ ok: false, error: "preview_expired" });
    expect([writes(), await rowOf(edit.key)]).toEqual([[], undefined]);
    await db.update(adAccount).set({ connectionId: nativeId }).where(eq(adAccount.id, NATIVE));
    expect(await applyEdit(memberId, edit.request)).toMatchObject({ ok: true });
  });

  it("goes through Zernio in its own names, with Zernio's check first", async () => {
    const edit = await editOf({ type: "adset", id: "201" }, (v) => ({ bid: { strategy: "LOWEST_COST_WITH_BID_CAP", amount: "3", roas: null }, audience: { ...audienceOf(v), places: audienceOf(v).places.slice(1) } }));
    expect(sent.map((c) => c.path)).toEqual(["/ad-sets/201/validations"]);
    expect(await applyEdit(memberId, edit.request)).toMatchObject({ ok: true });
    const { cities, location_types } = TARGETING.geo_locations;
    expect(writes()).toEqual([{ path: "PATCH /ad-sets/201", body: { bidStrategy: "LOWEST_COST_WITH_BID_CAP", bidAmount: 3, rawTargeting: { ...TARGETING, geo_locations: { cities, location_types } } } }]);
    const named = await editOf({ type: "campaign", id: "200" }, () => ({ name: "Wiosna" }));
    expect(await applyEdit(memberId, named.request)).toMatchObject({ ok: true });
    expect(writes().at(-1)).toEqual({ path: "PATCH /campaigns/200", body: { name: "Wiosna" } });
    expect((await db.select({ name: campaign.name }).from(campaign).where(eq(campaign.id, "200")))[0].name).toBe("Wiosna");
  });

  it("passes on why Meta would refuse, as plain text, and records no preview", async () => {
    for (const [id, detail] of [["101", "Cannot save: Budget too low"], ["201", "Meta says no"]]) {
      const loaded = await loadEdit(memberId, { type: "adset", id });
      if (!loaded.ok) throw new Error(loaded.error);
      expect(await previewEdit(memberId, { type: "adset", id }, { ...loaded.form.values, name: "refuse me" })).toEqual({ ok: false, error: "edit_refused", detail });
    }
    expect(await db.select().from(changePreview).where(eq(changePreview.memberId, memberId))).toEqual([]);
    expect(writes()).toEqual([]);
  });

  it("does not write over a value that moved, whatever the order of the spec's keys", async () => {
    const edit = await editOf({ type: "adset", id: "101" }, (v) => ({ audience: { ...audienceOf(v), ageMin: 30 } }));
    const node = world.get("101") as Node;
    world.set("101", { ...node, targeting: { ...TARGETING, excluded_custom_audiences: [{ id: "78" }] } });
    expect(await applyEdit(memberId, edit.request)).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(await rowOf(edit.key)).toMatchObject({ state: "failed", errorCode: "changed_meanwhile" });
    world.set("101", { ...node, targeting: Object.fromEntries(Object.entries(TARGETING).reverse()) });
    const again = await editOf({ type: "adset", id: "101" }, (v) => ({ audience: { ...audienceOf(v), ageMin: 30 } }));
    world.set("101", node);
    expect(await applyEdit(memberId, again.request)).toMatchObject({ ok: true });
    expect(writes()).toHaveLength(1);
  });

  it("says so when Meta takes an edit and keeps something else", async () => {
    const edit = await editOf({ type: "adset", id: "101" }, () => ({ name: "Nowa" }));
    answer = (call) => (call.method === "POST" ? json({ success: true }) : null);
    expect(await applyEdit(memberId, edit.request)).toEqual({ ok: false, error: "edit_not_kept" });
    const row = await rowOf(edit.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "edit_not_kept" });
    // The team hears of it, and that it did not come out as asked.
    await db.delete(notification).where(and(eq(notification.kind, "ad_change"), ne(notification.subjectId, row.id)));
    const mails: { text: string }[] = [];
    await sendPendingNotifications(async (all) => {
      mails.push(...all);
      return all.map(() => null);
    });
    expect(mails.some((m) => m.text.includes("still shows other settings") || m.text.includes("nadal pokazuje inne ustawienia"))).toBe(true);
  });

  it("gives no new end to an ad set that only its end stopped, also when it was switched on after the review", async () => {
    const ended = { end_time: "2026-11-30T23:59:00+0100" };
    for (const id of ["101", "201"]) {
      const target = { type: "adset" as const, id };
      set(id, ended);
      const loaded = await loadEdit(memberId, target);
      if (!loaded.ok) throw new Error(loaded.error);
      for (const end of ["2099-01-31T23:59", null]) expect(await previewEdit(memberId, target, { ...loaded.form.values, end })).toEqual({ ok: false, error: "ended_active" });
      set(id, { status: "PAUSED" });
      const edit = await editOf(target, () => ({ end: "2099-01-31T23:59" }));
      set(id, { status: "ACTIVE" });
      expect(await applyEdit(memberId, edit.request)).toEqual({ ok: false, error: "ended_active" });
      expect(await rowOf(edit.key)).toMatchObject({ state: "failed", errorCode: "ended_active" });
    }
    expect(writes()).toEqual([]);
  });

  it("adds only locations the member's own search found, under the name it found", async () => {
    const city = { kind: "city" as const, key: "2657001", name: "Warszawa", country: "PL", radius: 20 };
    const add = async (place: object) => {
      const loaded = await loadEdit(memberId, { type: "adset", id: "101" });
      if (!loaded.ok) throw new Error(loaded.error);
      const { values } = loaded.form;
      return previewEdit(memberId, { type: "adset", id: "101" }, { ...values, audience: { ...audienceOf(values), places: [...audienceOf(values).places, place as typeof city] } });
    };
    expect(await add(city)).toEqual({ ok: false, error: "place_unknown" });
    // What another member found does not count.
    expect(await searchPlaces(await newMember(), NATIVE, "Poz")).toMatchObject({ ok: true });
    expect(await add(city)).toEqual({ ok: false, error: "place_unknown" });
    expect(await searchPlaces(memberId, NATIVE, "Poz")).toMatchObject({ ok: true, places: [{ key: "2657001", name: "Poznań, Wielkopolskie" }, { key: "PL" }] });
    expect(await searchPlaces(memberId, NATIVE, "Pozn")).toMatchObject({ ok: true });
    const preview = await add(city);
    if (!preview.ok) throw new Error(preview.error);
    const [change] = preview.changes;
    expect(change.field === "places" && change.after.map((p) => p.name)).toEqual(["PL", "Poznań", "Poznań, Wielkopolskie"]);
    expect(await applyEdit(memberId, { key: preview.key, type: "adset", id: "101" })).toMatchObject({ ok: true });
    expect((await rowOf(preview.key)).after).not.toContain("Warszawa");
    expect(await add({ ...city, kind: "region" })).toEqual({ ok: false, error: "place_unknown" });
    // A country is its own code.
    expect(await add({ kind: "country", key: "DE", name: "x", country: "DE", radius: null })).toMatchObject({ ok: true });
  });

  it("reads the form from Meta at most 30 times a minute for a member", async () => {
    for (let i = 0; i < 30; i++) expect((await loadEdit(memberId, { type: "campaign", id: "100" })).ok).toBe(true);
    expect(await loadEdit(memberId, { type: "campaign", id: "100" })).toEqual({ ok: false, error: "rate_limited" });
    expect((await loadEdit(await newMember(), { type: "campaign", id: "100" })).ok).toBe(true);
  });

  it("needs the member's own preview of the last 10 minutes, and an object of a tracked account", async () => {
    const edit = await editOf({ type: "campaign", id: "100" }, () => ({ name: "Wiosna" }));
    expect(await applyEdit(await newMember(), edit.request)).toEqual({ ok: false, error: "preview_expired" });
    expect(await applyEdit(memberId, { ...edit.request, id: "200" })).toEqual({ ok: false, error: "preview_expired" });
    await expire(edit.key);
    expect(await applyEdit(memberId, edit.request)).toEqual({ ok: false, error: "preview_expired" });
    const late = await editOf({ type: "campaign", id: "100" }, () => ({ name: "Wiosna" }));
    await db.update(adAccount).set({ tracked: false }).where(eq(adAccount.id, NATIVE));
    expect(await applyEdit(memberId, late.request)).toEqual({ ok: false, error: "not_tracked" });
    expect(await loadEdit(memberId, { type: "adset", id: "101" })).toEqual({ ok: false, error: "not_tracked" });
    expect(await searchPlaces(memberId, NATIVE, "Poznań")).toEqual({ ok: false, error: "not_tracked" });
    expect(await loadEdit(memberId, { type: "campaign", id: "999" })).toEqual({ ok: false, error: "not_found" });
    // Meta says the object is on another account.
    world.set("200", { ...(world.get("200") as Node), account: "1" });
    expect(await loadEdit(memberId, { type: "campaign", id: "200" })).toEqual({ ok: false, error: "not_found" });
    expect(writes()).toEqual([]);
  });
});

describe("resuming says what it may spend, read live", () => {
  type Target = Parameters<typeof previewChange>[1];
  const spends = async (type: Target["type"], id: string) => {
    set(id, { status: "PAUSED" });
    const preview = await previewChange(memberId, { type, id });
    if (!preview.ok) throw new Error(preview.error);
    return preview.preview.spends;
  };
  const daily = (id: string, units: string) => ({ id, daily: units, lifetime: null, left: null });

  it.each(["1", "2"])("finds the budget that applies, on the object or above or below it: account %s", async (n) => {
    set(`${n}01`, { daily_budget: "7000" });
    expect(await spends("ad", `${n}11`)).toEqual({ heldBy: [], from: "adset", budgets: [daily(`${n}01`, "7000")] });
    expect(await spends("adset", `${n}01`)).toEqual({ heldBy: [], from: "adset", budgets: [daily(`${n}01`, "7000")] });
    // Only its switched-on ad sets count: 01 is paused now.
    expect(await spends("campaign", `${n}00`)).toEqual({ heldBy: [], from: "adsets", budgets: [daily(`${n}02`, "5000")] });
    set(`${n}02`, { status: "PAUSED" });
    expect(await spends("campaign", `${n}00`)).toEqual({ heldBy: ["adsets"], from: "adsets", budgets: [] });

    set(`${n}00`, { daily_budget: "0", lifetime_budget: "90000", budget_remaining: "1000" });
    for (const s of ["1", "2"]) set(`${n}0${s}`, { daily_budget: "0" });
    const shared = { heldBy: ["adsets"], from: "campaign", budgets: [{ id: `${n}00`, daily: null, lifetime: "90000", left: "1000" }] };
    expect([await spends("campaign", `${n}00`), await spends("adset", `${n}01`), await spends("ad", `${n}11`)]).toEqual([shared, { ...shared, heldBy: ["campaign"] }, { ...shared, heldBy: ["campaign", "adset"] }]);
  });

  /** The dialog's preview of a paused object, and its confirmation. */
  const resume = async (type: Target["type"], id: string) => {
    set(id, { status: "PAUSED" });
    const preview = await previewChange(memberId, { type, id });
    if (!preview.ok) throw new Error(preview.error);
    const { key, spendsError } = preview.preview;
    return { spendsError, key, confirm: () => applyChange(memberId, { key, type, id, field: "status", before: "paused", after: "active" }) };
  };

  it("resumes nothing when a budget is missing, unreadable or in a currency Zernio does not confirm", async () => {
    const unknown = { ok: false, error: "resume_budget_unknown" };
    set("102", { daily_budget: "0" });
    const missing = await resume("campaign", "100");
    expect([missing.spendsError, await missing.confirm()]).toEqual(["budget_missing", unknown]);
    const unreadable = (call: Sent) => (call.path === "/100" ? json({ error: { code: 2 } }, 500) : null);
    answer = unreadable;
    const failed = await resume("ad", "111");
    expect([failed.spendsError, await failed.confirm()]).toEqual(["meta_unavailable", unknown]);
    answer = null;
    zernioCurrency = "KWD";
    const foreign = await resume("adset", "201");
    expect([foreign.spendsError, await foreign.confirm()]).toEqual(["currency_unknown", unknown]);

    // Read before the dialog, but not right before the write.
    const late = await resume("ad", "111");
    answer = unreadable;
    expect(await late.confirm()).toEqual(unknown);
    expect(await rowOf(late.key)).toMatchObject({ state: "failed", errorCode: "resume_budget_unknown" });
    expect(writes()).toEqual([]);
  });

  it("resumes only with the budget that was shown, wherever it lies", async () => {
    for (const [type, id, holder, more] of [
      ["ad", "111", "101", { daily_budget: "90000" }],
      ["adset", "202", "202", { daily_budget: "90000" }],
      ["campaign", "200", "201", { daily_budget: "90000" }],
      ["adset", "101", "100", { daily_budget: "90000" }],
    ] as const) {
      if (id === "101") set("101", { daily_budget: "0" });
      if (id === "101") set("100", { daily_budget: "5000" });
      const { key, confirm } = await resume(type, id);
      set(holder, more);
      expect(await confirm()).toEqual({ ok: false, error: "resume_budget_changed" });
      expect(await rowOf(key)).toMatchObject({ state: "failed", errorCode: "resume_budget_changed" });
      expect(writes()).toEqual([]);
      // Shown anew, it goes.
      expect(await (await resume(type, id)).confirm()).toEqual({ ok: true, readBack: "active" });
      sent = [];
    }
  });

  it("raises a lifetime budget used up since the dialog only once the dialog could say it starts spending again", async () => {
    set("100", { daily_budget: "0", lifetime_budget: "90000", budget_remaining: "5000" });
    const raise = async () => {
      const preview = await previewChange(memberId, { type: "campaign", id: "100" });
      if (!preview.ok) throw new Error(preview.error);
      return () => applyChange(memberId, { key: preview.preview.key, type: "campaign", id: "100", field: "lifetime_budget", before: "90000", after: "95000" });
    };
    const early = await raise();
    // A few cents left: Meta may have stopped it already.
    set("100", { budget_remaining: "7" });
    expect(await early()).toEqual({ ok: false, error: "changed_meanwhile" });
    expect(writes()).toEqual([]);
    expect(await (await raise())()).toEqual({ ok: true, readBack: "95000" });
  });

  it("takes no amount shown in a currency the account no longer has, but still pauses", async () => {
    const confirm = async (field: "status" | "daily_budget", before: string, after: string) => {
      await db.update(adAccount).set({ currency: "PLN" }).where(eq(adAccount.id, ZERNIO));
      const preview = await previewChange(memberId, { type: "adset", id: "201" });
      if (!preview.ok) throw new Error(preview.error);
      // Corrected while the dialog is open.
      await db.update(adAccount).set({ currency: "JPY" }).where(eq(adAccount.id, ZERNIO));
      zernioCurrency = "JPY";
      const result = await applyChange(memberId, { key: preview.preview.key, type: "adset", id: "201", field, before, after });
      zernioCurrency = "PLN";
      return result;
    };
    try {
      expect(await confirm("daily_budget", "5000", "6000")).toEqual({ ok: false, error: "changed_meanwhile" });
      expect(writes()).toEqual([]);
      expect(await confirm("status", "active", "paused")).toEqual({ ok: true, readBack: "paused" });
      expect(await confirm("status", "paused", "active")).toEqual({ ok: false, error: "changed_meanwhile" });
      expect(writes()).toHaveLength(1);
    } finally {
      await db.update(adAccount).set({ currency: "PLN" }).where(eq(adAccount.id, ZERNIO));
    }
  });

  it("tells what else is off, and asks again when that was switched on since", async () => {
    for (const n of ["1", "2"]) {
      set(`${n}00`, { status: "PAUSED" });
      set(`${n}01`, { status: "PAUSED", end_time: "2020-01-01T00:00:00+0100" });
      expect(await spends("ad", `${n}11`)).toMatchObject({ heldBy: ["campaign", "adset", "ended"] });
      expect(await spends("adset", `${n}01`)).toMatchObject({ heldBy: ["campaign", "ended"] });
      set(`${n}02`, { status: "PAUSED" });
      expect(await spends("campaign", `${n}00`)).toMatchObject({ heldBy: ["adsets"] });
      set(`${n}01`, { status: "ACTIVE", end_time: undefined });
      const { confirm } = await resume("ad", `${n}11`);
      set(`${n}00`, { status: "ACTIVE" });
      expect(await confirm()).toEqual({ ok: false, error: "resume_budget_changed" });
    }
    expect(writes()).toEqual([]);
  });

  it.each([["111", "DISAPPROVED", "rejected"], ["111", "PENDING_REVIEW", "in_review"], ["211", "DISAPPROVED", "rejected"], ["211", "PENDING_REVIEW", "in_review"]] as const)("does not promise that ad %s starts while Meta says %s", async (id, said, hold) => {
    answer = (call) => {
      if (call.method !== "GET" || !call.path.includes(`/${id}`)) return null;
      return id === "111" ? json({ ...graphNode(id), effective_status: said }) : json({ configuredStatus: world.get(id)?.status, platformStatus: said, statusReadAt: "now" });
    };
    expect(await spends("ad", id)).toMatchObject({ heldBy: [hold] });
  });

  it("tells an obstacle that came after the dialog with the answer", async () => {
    const { confirm } = await resume("ad", "111");
    set("100", { status: "PAUSED" });
    expect(await confirm()).toEqual({ ok: true, readBack: "active", heldBy: ["campaign"] });
  });

  it("leaves out ad sets that have ended", async () => {
    set("101", { end_time: "2026-11-30T23:59:00+0100" });
    set("102", { end_time: "2099-11-30T23:59:00+0100" });
    expect(await spends("campaign", "100")).toEqual({ heldBy: [], from: "adsets", budgets: [daily("102", "5000")] });
  });

  it("in bulk resumes what can be, and refuses the rest one by one", async () => {
    for (const id of ["101", "102"]) set(id, { status: "PAUSED" });
    const preview = await previewBulkStatus(memberId, NATIVE, "adset", ["101", "102"]);
    if (!preview.ok) throw new Error(preview.error);
    set("102", { daily_budget: "90000" });
    const results = await applyBulkStatus(memberId, { type: "adset", after: "active", items: preview.objects.map(({ key, id }) => ({ key: key as string, id })) });
    expect(results.map((r) => r.outcome)).toEqual([{ ok: true, readBack: "active" }, { ok: false, error: "resume_budget_changed" }]);
    expect(writes().map((w) => w.path)).toEqual(["POST /101"]);
  });

  it("reads what several share once, and leaves a running object without it", async () => {
    for (const id of ["111", "112"]) set(id, { status: "PAUSED" });
    let parents = 0;
    answer = (call) => {
      if (call.path === "/100") parents++;
      return null;
    };
    const preview = await previewBulkStatus(memberId, NATIVE, "ad", ["111", "112", "113"]);
    if (!preview.ok) throw new Error(preview.error);
    const shared = { heldBy: [], from: "adset", budgets: [daily("101", "5000")] };
    expect(preview).toMatchObject({ currency: "PLN", objects: [{ spends: shared }, { spends: shared }, { status: "active", spends: null }] });
    expect(parents).toBe(1);
  });
});

async function copyOf(target: { type: "campaign" | "adset" | "ad"; id: string }, name: string) {
  const preview = await previewCopy(memberId, target);
  if (!preview.ok) throw new Error(preview.error);
  return { preview, request: { key: preview.key, ...target, name } };
}

/** A session that ended after the preview: asked in the transaction that records the change. */
const signedOut = async () => false;
it("records and sends no edit, copy, removal or switch of a member who is not signed in any more", async () => {
  const ended = { ok: false, error: "unauthorized" };
  const edit = await editOf({ type: "adset", id: "101" }, () => ({ name: "Inna" }));
  expect(await applyEdit(memberId, edit.request, signedOut)).toEqual(ended);
  const copy = await copyOf({ type: "ad", id: "111" }, "Kopia");
  expect(await applyCopy(memberId, copy.request, signedOut)).toEqual(ended);
  set("112", { status: "PAUSED" });
  const removal = await previewRemove(memberId, { type: "ad", id: "112" });
  if (!removal.ok) throw new Error(removal.error);
  expect(await applyRemove(memberId, { key: removal.key, type: "ad", id: "112", how: "deleted", confirmName: String(world.get("112")?.name) }, signedOut)).toEqual(ended);
  const shown = await previewChange(memberId, { type: "ad", id: "111" });
  if (!shown.ok) throw new Error(shown.error);
  expect(await applyChange(memberId, { key: shown.preview.key, type: "ad", id: "111", field: "status", before: "active", after: "paused" }, signedOut)).toEqual(ended);
  expect(writes()).toEqual([]);
  expect(await db.select().from(adChange).where(eq(adChange.requestedBy, memberId))).toEqual([]);
  // Signed in again, the same confirmation still counts.
  expect(await applyEdit(memberId, edit.request)).toMatchObject({ ok: true });
});

describe("copying", () => {
  it("makes no further object once the member's access ended, and says how much was made; a sign-out stops nothing", async () => {
    const [mine, colleague] = await Promise.all(["Mine", "Colleague"].map((name) => createMember(`${name}.${randomBytes(4).toString("hex")}@db-test.example`.toLowerCase(), name, "db-test-password-1234")));
    if (!mine.ok || !colleague.ok) throw new Error("member");
    const by = await signedIn(mine.userId);
    const copyingWhile = async (then: () => Promise<unknown>, when: (url: URL, init: RequestInit) => boolean) => {
      const shown = await previewCopy(by.id, { type: "adset", id: "101" });
      if (!shown.ok) throw new Error(shown.error);
      const answered = globalThis.fetch;
      let done = false;
      vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
        const response = await answered(input, init);
        if (!done && when(new URL(input), init)) {
          done = true;
          await then();
        }
        return response;
      });
      sent = [];
      const result = await applyCopy(by.id, { key: shown.key, type: "adset", id: "101", name: "Zestaw 1" }, (tx) => stillSignedIn(tx, by.id, by.sessionId));
      vi.stubGlobal("fetch", answered);
      return { result, writes: writes().length, row: await rowOf(shown.key) };
    };
    const copied = (url: URL, init: RequestInit) => init.method === "POST" && url.pathname.endsWith("/copies");
    const whole = await copyingWhile(() => db.delete(session).where(eq(session.id, by.sessionId)), copied);
    expect(whole).toMatchObject({ result: { ok: true, made: 3, of: 3 }, writes: 3 });

    by.sessionId = (await signedIn(by.id)).sessionId;
    const part = await copyingWhile(() => deactivateMember(colleague.userId, by.id), copied);
    expect(part).toMatchObject({ result: { ok: false, error: "copy_incomplete", made: 1 }, writes: 1, row: { state: "failed", errorCode: "copy_incomplete" } });
    expect((await db.select().from(notification).where(eq(notification.subjectId, part.row.id))).length).toBeGreaterThan(0);

    await reactivateMember(colleague.userId, by.id);
    by.sessionId = (await signedIn(by.id)).sessionId;
    const none = await copyingWhile(() => deactivateMember(colleague.userId, by.id), (_, init) => (init.method ?? "GET") === "GET");
    expect(none).toMatchObject({ result: { ok: false, error: "access_ended", made: 0 }, writes: 0, row: { state: "failed", errorCode: "access_ended" } });
  });

  it("copies natively level by level, paused, into its own copies, and shows the new campaign at once", async () => {
    world.set("103", { ...(world.get("101") as Node), status: "ARCHIVED" });
    const { preview, request } = await copyOf({ type: "campaign", id: "100" }, "Zima (kopia)");
    expect(preview).toMatchObject({ name: "Zima", adsets: 2, ads: 3 });
    const result = await applyCopy(memberId, request);
    expect(result).toMatchObject({ ok: true, made: 6, of: 6 });
    const id = result.ok ? (result.id as string) : "";
    expect(graphNode(id)).toMatchObject({ name: "Zima (kopia)", status: "PAUSED" });
    expect([inside(id, "adset"), inside(id, "ad")].map((l) => l.map(([, n]) => [n.name, n.status]).sort())).toEqual([
      [["Zestaw 1", "PAUSED"], ["Zestaw 2", "PAUSED"]],
      [["Reklama 1", "PAUSED"], ["Reklama 2", "PAUSED"], ["Reklama 3", "PAUSED"]],
    ]);
    // The sources are as they were.
    expect([inside("100", "adset").length, inside("100", "ad").length]).toEqual([3, 3]);
    const copies = writes().filter((w) => w.path.endsWith("/copies"));
    expect(copies).toHaveLength(6);
    expect(copies.every((w) => w.body.status_option === "PAUSED")).toBe(true);

    const row = await rowOf(request.key);
    expect(row).toMatchObject({ field: "copy", state: "applied", after: "Zima (kopia)", readBack: id });
    expect(Object.keys(row.made ?? {}).sort()).toEqual(["100", "101", "102", "111", "112", "113"]);
    expect((await db.select().from(campaign).where(eq(campaign.id, id)))[0]).toMatchObject({ name: "Zima (kopia)", status: "paused", objective: "OUTCOME_LEADS", adAccountId: NATIVE });
    expect((await db.select().from(adAccount).where(eq(adAccount.id, NATIVE)))[0].syncRequestedAt).not.toBeNull();
    // The same key again makes nothing more.
    expect(await applyCopy(memberId, request)).toEqual({ ok: true, id, made: 6, of: 6 });
    expect(writes().filter((w) => w.path.endsWith("/copies"))).toHaveLength(6);
  });

  it("keeps what was made when a part fails, says how much, and never goes on by itself", async () => {
    const { request } = await copyOf({ type: "campaign", id: "100" }, "Kopia");
    answer = (call) => (call.path === "/112/copies" ? refused("No payor") : null);
    const result = await applyCopy(memberId, request);
    // The three ads go out together: the refused one does not stop the two beside it.
    expect(result).toEqual({ ok: false, error: "copy_incomplete", detail: "Cannot save: No payor", made: 5, id: expect.any(String) });
    const row = await rowOf(request.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "copy_incomplete", readBack: row.made?.["100"] });
    expect((await db.select().from(campaign).where(eq(campaign.id, String(row.readBack))))[0]).toMatchObject({ status: "paused", name: "Kopia" });
    const count = sent.length;
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "copy_incomplete", made: 5, id: row.readBack });
    expect(sent).toHaveLength(count);
  });

  it("does not try again when Meta did not answer", async () => {
    const { request } = await copyOf({ type: "ad", id: "111" }, "Reklama 1b");
    answer = (call) => (call.path === "/111/copies" ? json({ error: { code: 2, message: "try later" } }, 500) : null);
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "copy_unknown", made: 0 });
    expect(writes()).toHaveLength(1);
  });

  it("copies an ad set and an ad into where they are", async () => {
    const adsetCopy = await applyCopy(memberId, (await copyOf({ type: "adset", id: "101" }, "Zestaw 1b")).request);
    expect(adsetCopy).toMatchObject({ ok: true, made: 3 });
    const adCopy = await applyCopy(memberId, (await copyOf({ type: "ad", id: "111" }, "Reklama 1b")).request);
    expect(adCopy).toMatchObject({ ok: true, made: 1 });
    if (!adsetCopy.ok || !adCopy.ok) throw new Error("copy");
    expect((await db.select().from(adset).where(eq(adset.id, String(adsetCopy.id))))[0]).toMatchObject({ campaignId: "100", name: "Zestaw 1b", ownStatus: "paused" });
    expect((await db.select().from(ad).where(eq(ad.id, String(adCopy.id))))[0]).toMatchObject({ adsetId: "101", name: "Reklama 1b", ownStatus: "paused" });
  });

  it("copies through Zernio in one call and follows its job; another name is set afterwards", async () => {
    const { request } = await copyOf({ type: "campaign", id: "200" }, "Zima 2");
    const result = await applyCopy(memberId, request);
    expect(result).toMatchObject({ ok: true, made: 6, of: 6 });
    expect(writes()).toEqual([{ path: "POST /campaigns/200/copies", body: { deepCopy: true, renameStrategy: "ONLY_TOP_LEVEL_RENAME", renameSuffix: " 2" } }]);
    const other = await applyCopy(memberId, (await copyOf({ type: "adset", id: "201" }, "Nowy")).request);
    expect(other).toMatchObject({ ok: true });
    expect(writes().slice(1)).toEqual([{ path: "POST /ad-sets/201/copies", body: { deepCopy: true, renameStrategy: "NO_RENAME" } }, { path: `PATCH /ad-sets/${other.ok && other.id}`, body: { name: "Nowy" } }]);

    const failing = await copyOf({ type: "ad", id: "211" }, "Reklama 1b");
    answer = (call) => (call.path.startsWith("/jobs/") ? json({ id: "j", status: "failed", result: null, errors: [{ code: "platform_api_error", message: "x", details: { platformError: { error_user_msg: "Deprecated enhancements" } } }] }) : null);
    expect(await applyCopy(memberId, failing.request)).toEqual({ ok: false, error: "copy_refused", detail: "Deprecated enhancements", made: 0 });
  });

  it("copies nothing on an account whose currency Zernio does not confirm", async () => {
    const { request } = await copyOf({ type: "campaign", id: "200" }, "Zima 2");
    zernioCurrency = "KWD";
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "copy_currency_unknown" });
    expect(await previewCopy(memberId, { type: "ad", id: "211" })).toEqual({ ok: false, error: "copy_currency_unknown" });
    expect(await rowOf(request.key)).toBeUndefined();
    expect(writes()).toEqual([]);
  });

  it("switches off a copy Zernio made running, and says so when it stays on or cannot be read", async () => {
    let refusing = false;
    const running = (call: Sent) => {
      // The job says it is done; the copy is on.
      if (call.path.startsWith("/jobs/")) set(call.path.slice(6), { status: "ACTIVE" });
      return refusing && call.method === "PATCH" ? json({ error: { code: "invalid_field_value" } }, 400) : null;
    };
    answer = running;
    const off = await applyCopy(memberId, (await copyOf({ type: "campaign", id: "200" }, "Zima 2")).request);
    // Paused, and the member is told that it ran.
    expect(off).toMatchObject({ ok: true, made: 6, wasOn: true });
    const id = off.ok ? String(off.id) : "";
    expect(writes()).toEqual([expect.objectContaining({ path: "POST /campaigns/200/copies" }), { path: `PATCH /campaigns/${id}`, body: { status: "paused" } }]);
    expect((await db.select().from(campaign).where(eq(campaign.id, id)))[0].status).toBe("paused");

    refusing = true;
    const { request } = await copyOf({ type: "campaign", id: "200" }, "Zima 3");
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "copy_not_paused", made: 6, id: expect.any(String) });
    const row = await rowOf(request.key);
    expect(row).toMatchObject({ state: "failed", errorCode: "copy_not_paused" });
    expect((await db.select().from(campaign).where(eq(campaign.id, String(row.readBack))))[0].status).toBe("active");

    // Not readable: nothing is claimed about its switch, neither to the member nor in our copy.
    const later = await copyOf({ type: "adset", id: "201" }, "Zestaw 1b");
    let made = "";
    answer = (call) => {
      if (call.path.startsWith("/jobs/")) made = call.path.slice(6);
      return made && call.method === "GET" && call.path === `/ad-sets/${made}` ? json({ error: { code: "resource_not_found" } }, 404) : null;
    };
    expect(await applyCopy(memberId, later.request)).toEqual({ ok: false, error: "copy_unchecked", made: 3, id: made });
    expect(writes().at(-1)).toEqual({ path: `PATCH /ad-sets/${made}`, body: { status: "paused" } });
    expect((await db.select().from(adset).where(eq(adset.id, made)))[0]).toMatchObject({ name: "Zestaw 1b", ownStatus: null, effectiveStatus: null });
  });

  it("never lets a copy Zernio lost track of pass for a paused one", async () => {
    const lost = async (failing: typeof answer) => {
      const { request } = await copyOf({ type: "ad", id: "211" }, "Reklama 1b");
      answer = failing;
      const result = await applyCopy(memberId, request);
      answer = null;
      return result;
    };
    expect(await lost((call) => (call.path.endsWith("/copies") ? json({ error: { code: "internal_error" } }, 500) : null))).toEqual({ ok: false, error: "copy_lost", made: 0 });
    expect(await lost((call) => (call.path.startsWith("/jobs/") ? json({ id: "j", status: "failed", result: null, errors: [{ code: "outcome_unknown", message: "x" }] }) : null))).toEqual({ ok: false, error: "copy_lost", made: 0 });
    const lostRows = await db.select({ id: adChange.id }).from(adChange).where(and(eq(adChange.requestedBy, memberId), eq(adChange.errorCode, "copy_lost")));
    expect(lostRows).toHaveLength(2);
    for (const { id } of lostRows) expect(await db.select({ channel: notification.channel }).from(notification).where(eq(notification.subjectId, id))).toEqual([{ channel: "email" }]);

    // The server stopped half-way, once before and once after it knew the copy's id.
    for (const made of [null, "9901"]) {
      const { request } = await copyOf({ type: "ad", id: "211" }, "Reklama 1b");
      const [{ id }] = await db
        .insert(adChange)
        .values({ connectionId: zernioId, source: "zernio", adAccountId: ZERNIO, campaignId: "200", objectType: "ad", objectId: "211", objectName: "Reklama 1", field: "copy", before: JSON.stringify({ name: "Reklama 1", adsets: [], ads: [] }), after: request.name, requestedBy: memberId, idempotencyKey: request.key })
        .returning({ id: adChange.id });
      if (made) await remember(id, "211", made);
      await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, id));
      expect(await applyCopy(memberId, request)).toEqual(made ? { ok: false, error: "copy_unchecked", made: 1, id: made } : { ok: false, error: "copy_lost", made: 0 });
    }
  });

  it("answers a copy asked for again: still running, or ended when the server stopped half-way", async () => {
    const { request } = await copyOf({ type: "ad", id: "111" }, "Reklama 1b");
    const [{ id }] = await db
      .insert(adChange)
      .values({ connectionId: nativeId, source: "native", adAccountId: NATIVE, campaignId: "100", objectType: "ad", objectId: "111", objectName: "Reklama 1", field: "copy", before: JSON.stringify({ name: "Reklama 1", adsets: [], ads: [] }), after: request.name, requestedBy: memberId, idempotencyKey: request.key })
      .returning({ id: adChange.id });
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "change_in_progress" });
    // The history is append-only, so past its trigger.
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.update(adChange).set({ requestedAt: sql`now() - interval '6 minutes'` }).where(eq(adChange.id, id));
    });
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "interrupted", made: 0 });
    expect(writes()).toEqual([]);
  });

  it("says that a copy ran also when its rename failed, and when the answer is asked for again", async () => {
    answer = (call) => {
      if (call.path.startsWith("/jobs/")) set(call.path.slice(6), { status: "ACTIVE" });
      return call.method === "PATCH" && call.body.name ? json({ error: { code: "invalid_field_value" } }, 400) : null;
    };
    const unnamed = await copyOf({ type: "adset", id: "201" }, "Nowy");
    expect(await applyCopy(memberId, unnamed.request)).toMatchObject({ ok: false, error: "copy_not_named", wasOn: true });
    expect(await applyCopy(memberId, unnamed.request)).toMatchObject({ ok: false, error: "copy_not_named", made: 1, wasOn: true });
    const { request } = await copyOf({ type: "campaign", id: "200" }, "Zima 2");
    const first = await applyCopy(memberId, request);
    expect(first).toMatchObject({ ok: true, wasOn: true });
    expect(await applyCopy(memberId, request)).toEqual(first);
  });

  it.each([["not known", "copy_unchecked", 404], ["on", "copy_not_paused", 200]] as const)("closes a copy that took too long to be paused, its switch %s", async (_, error, status) => {
    const { request } = await copyOf({ type: "adset", id: "201" }, "Zestaw 1b");
    const fetched = globalThis.fetch;
    let made = "";
    vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
      const path = new URL(input).pathname;
      if (path.includes("/jobs/")) {
        made = path.split("/").at(-1) as string;
        set(made, { status: "ACTIVE" });
        // As if every answer until now had taken half a minute (the history is append-only, so past its trigger).
        await db.transaction(async (tx) => {
          await tx.execute(sql`set local session_replication_role = replica`);
          await tx.update(adChange).set({ requestedAt: sql`now() - interval '6 minutes'` }).where(eq(adChange.idempotencyKey, request.key));
        });
      }
      return made && status === 404 && path.endsWith(`/ad-sets/${made}`) ? json({ error: { code: "resource_not_found" } }, 404) : fetched(input, init);
    });
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error, made: 3, id: made });
    expect(await rowOf(request.key)).toMatchObject({ state: "failed", errorCode: error, readBack: made });
  });

  it(`copies at most ${COPIED_PER_WINDOW} objects per member in 10 minutes; a copy that made nothing does not count`, async () => {
    const adsets = Array.from({ length: 48 }, (_, i) => `6${i}`);
    const row = { connectionId: nativeId, source: "native" as const, adAccountId: NATIVE, campaignId: "100", objectType: "campaign" as const, objectName: "Zima", field: "copy" as const, before: JSON.stringify({ name: "Zima", adsets, ads: [] }), after: "Kopia", requestedBy: memberId };
    const past = async (errorCode: string | null) => {
      const [{ id }] = await db.insert(adChange).values({ ...row, objectId: `7${next++}`, idempotencyKey: randomUUID() }).returning({ id: adChange.id });
      await db.update(adChange).set(errorCode ? { state: "failed", errorCode } : { state: "applied" }).where(eq(adChange.id, id));
    };
    await past(null);
    await past("changed_meanwhile");
    await past("copy_unknown");
    // 49 + 49 so far: an ad set with its two ads would be 101, an ad alone 99.
    const over = await copyOf({ type: "adset", id: "101" }, "Kopia");
    expect(await applyCopy(memberId, over.request)).toEqual({ ok: false, error: "copy_limit" });
    expect(await rowOf(over.request.key)).toBeUndefined();
    expect(await applyCopy(memberId, (await copyOf({ type: "ad", id: "111" }, "Kopia")).request)).toMatchObject({ ok: true });
  });

  it("refuses more than 50 objects before anything is made, an old preview, and an object that holds something else now", async () => {
    const { request } = await copyOf({ type: "adset", id: "101" }, "Kopia");
    const late = await copyOf({ type: "adset", id: "101" }, "Kopia");
    await expire(late.request.key);
    expect(await applyCopy(memberId, late.request)).toEqual({ ok: false, error: "preview_expired" });
    for (let i = 0; i < MAX_COPY; i++) world.set(`5${i}`, { ...(world.get("111") as Node) });
    expect(await applyCopy(memberId, request)).toEqual({ ok: false, error: "changed_meanwhile", made: 0 });
    expect(await previewCopy(memberId, { type: "adset", id: "101" })).toEqual({ ok: false, error: "copy_too_large" });
    await db.update(adAccount).set({ tracked: false });
    expect(await previewCopy(memberId, { type: "ad", id: "113" })).toEqual({ ok: false, error: "not_tracked" });
    expect(writes()).toEqual([]);
  });
});

async function removalOf(target: { type: "campaign" | "adset" | "ad"; id: string }, how: "archived" | "deleted", confirmName: string, member = memberId) {
  const preview = await previewRemove(member, target);
  if (!preview.ok) throw new Error(preview.error);
  return { preview, request: { key: preview.key, ...target, how, confirmName } };
}

describe("archiving and deleting", () => {
  // Only what is paused can go.
  beforeEach(() => {
    for (const id of world.keys()) set(id, { status: "PAUSED" });
  });

  it("takes nothing that is switched on: not at the preview, and not when it was switched on after it", async () => {
    for (const [target, name] of [[{ type: "campaign", id: "100" }, "Zima"], [{ type: "adset", id: "201" }, "Zestaw 1"], [{ type: "ad", id: "211" }, "Reklama 1"]] as [{ type: "campaign" | "adset" | "ad"; id: string }, string][]) {
      const { request } = await removalOf(target, "deleted", name);
      set(target.id, { status: "ACTIVE" });
      expect(await previewRemove(memberId, target)).toEqual({ ok: false, error: "remove_active" });
      expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "remove_active" });
      expect(await rowOf(request.key)).toMatchObject({ state: "failed", errorCode: "remove_active", readBack: "active" });
      expect(writes()).toEqual([]);
    }
    // Switched on between the two reads before the write.
    const { request } = await removalOf({ type: "campaign", id: "200" }, "deleted", "Zima");
    let read = 0;
    answer = (call) => {
      if (call.path === "/campaigns/200" && ++read === 2) set("200", { status: "ACTIVE" });
      return null;
    };
    expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "remove_active" });
    expect(writes()).toEqual([]);
  });

  it("says what goes and what stays, needs the name, and gives everything inside its new state", async () => {
    await db.insert(lead).values({ metaLeadId: "l1", source: "native", formId: "1", adAccountId: NATIVE, campaignId: "100", adsetId: "101", adId: "111", createdTime: new Date() } as typeof lead.$inferInsert);
    await db.update(ad).set({ ownStatus: "deleted" }).where(eq(ad.id, "113"));
    const { preview, request } = await removalOf({ type: "campaign", id: "100" }, "archived", "zla nazwa");
    expect(preview).toMatchObject({ name: "Zima", adsets: 2, ads: 3, leads: 1, canArchive: true });
    expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "name_mismatch" });
    expect(writes()).toEqual([]);
    expect(await applyRemove(memberId, { ...request, confirmName: " ZIMA " })).toEqual({ ok: true, readBack: "archived" });
    expect(writes()).toEqual([{ path: "POST /100", body: { status: "ARCHIVED" } }]);
    expect((await db.select().from(campaign).where(eq(campaign.id, "100")))[0].status).toBe("archived");
    expect((await db.select({ s: adset.ownStatus }).from(adset).where(eq(adset.campaignId, "100"))).map((r) => r.s)).toEqual(["archived", "archived"]);
    expect((await db.select({ id: ad.id, s: ad.ownStatus }).from(ad).where(eq(ad.campaignId, "100")).orderBy(ad.id)).map((r) => r.s)).toEqual(["archived", "archived", "deleted"]);
    expect(await db.select().from(lead)).toHaveLength(1);
    expect(await rowOf(request.key)).toMatchObject({ field: "delete", before: "paused", after: "archived", state: "applied" });
  });

  it("deletes through Zernio, and has no archive there", async () => {
    const { preview, request } = await removalOf({ type: "adset", id: "201" }, "archived", "Zestaw 1");
    expect(preview).toMatchObject({ adsets: 0, ads: 2, canArchive: false });
    expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "archive_unavailable" });
    expect(await applyRemove(memberId, { ...request, how: "deleted" })).toEqual({ ok: true, readBack: "deleted" });
    expect(writes()).toEqual([{ path: "DELETE /ad-sets/201", body: {} }]);
    expect((await db.select({ id: ad.id }).from(ad).where(and(eq(ad.adsetId, "201"), eq(ad.ownStatus, "deleted"))))).toHaveLength(2);
    expect((await db.select().from(campaign).where(eq(campaign.id, "200")))[0].status).toBe("active");
  });

  it("is not done when the object is still there, was archived meanwhile, or the preview is old", async () => {
    const still = await removalOf({ type: "ad", id: "211" }, "deleted", "Reklama 1");
    answer = (call) => (call.method === "DELETE" ? json(null, 204) : null);
    expect(await applyRemove(memberId, still.request)).toEqual({ ok: false, error: "remove_refused" });
    expect((await db.select().from(ad).where(eq(ad.id, "211")))[0].ownStatus).toBe("paused");
    answer = null;
    const moved = await removalOf({ type: "ad", id: "111" }, "deleted", "Reklama 1");
    set("111", { status: "ARCHIVED" });
    expect(await applyRemove(memberId, moved.request)).toEqual({ ok: false, error: "changed_meanwhile" });
    set("111", { status: "PAUSED" });
    const late = await removalOf({ type: "ad", id: "111" }, "deleted", "Reklama 1");
    await expire(late.request.key);
    expect(await applyRemove(memberId, late.request)).toEqual({ ok: false, error: "preview_expired" });
    await db.update(adAccount).set({ tracked: false });
    expect(await previewRemove(memberId, { type: "ad", id: "111" })).toEqual({ ok: false, error: "not_tracked" });
  });

  it("takes nothing along that was put in after the member saw the list", async () => {
    for (const [target, name, extra] of [
      [{ type: "campaign", id: "100" }, "Zima", { kind: "adset", account: NATIVE, parent: "100", name: "Nowy", status: "ACTIVE" }],
      [{ type: "adset", id: "201" }, "Zestaw 1", { kind: "ad", account: ZERNIO, parent: "201", name: "Nowa", status: "PAUSED" }],
    ] as [{ type: "campaign" | "adset"; id: string }, string, Node][]) {
      const { request } = await removalOf(target, "deleted", name);
      world.set(`8${next++}`, extra);
      expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "changed_meanwhile" });
      expect(await rowOf(request.key)).toMatchObject({ state: "failed", errorCode: "changed_meanwhile", before: "paused" });
    }
    expect(writes()).toEqual([]);
    // Shown again with it, it goes.
    expect(await applyRemove(memberId, (await removalOf({ type: "campaign", id: "100" }, "deleted", "Zima")).request)).toMatchObject({ ok: true });
  });

  it.each([["111", NATIVE], ["211", ZERNIO]])("does not take an ad it lost sight of for a deleted one: %s", async (id, account) => {
    let reads = true;
    let gone = false;
    const unknown = () => (account === NATIVE ? json({ error: { code: 100, error_subcode: 33 } }, 400) : json({ error: { code: "resource_not_found" } }, 404));
    answer = (call) => {
      if (call.path.includes(`act_${account}`) && (call.path.endsWith("/dsa-defaults") || account === NATIVE)) {
        return !reads ? unknown() : account === NATIVE ? json({ id: `act_${NATIVE}` }) : json({ beneficiary: null, payor: null });
      }
      const write = account === NATIVE ? call.method === "POST" && call.path === `/${id}` : call.method === "DELETE";
      if (write) gone = true;
      if (write) return json({ error: { code: account === NATIVE ? 2 : "internal_error" } }, 500);
      return gone && call.path.includes(`/${id}`) ? unknown() : null;
    };
    const first = await removalOf({ type: "ad", id }, "deleted", "Reklama 1");
    reads = false;
    expect(await applyRemove(memberId, first.request)).toEqual({ ok: false, error: "change_unknown" });
    // With the account in sight, an ad that was there right before the write went with it.
    gone = false;
    const second = await removalOf({ type: "ad", id }, "deleted", "Reklama 1");
    reads = true;
    expect(await applyRemove(memberId, second.request)).toMatchObject({ ok: true });
  });

  it("does not take an unreadable switch for a deletion", async () => {
    const { request } = await removalOf({ type: "ad", id: "211" }, "deleted", "Reklama 1");
    let asked = false;
    answer = (call) => {
      if (call.method === "DELETE") {
        asked = true;
        return json({ error: { code: "internal_error" } }, 500);
      }
      return asked && call.path.endsWith("/live-status") ? json({ configuredStatus: null, platformStatus: "PENDING_REVIEW", statusReadAt: "now" }) : null;
    };
    expect(await applyRemove(memberId, request)).toEqual({ ok: false, error: "change_unknown" });
    expect(await rowOf(request.key)).toMatchObject({ state: "failed", readBack: null });
    expect((await db.select().from(ad).where(eq(ad.id, "211")))[0].ownStatus).not.toBe("deleted");
  });

  it(`allows ${REMOVALS_PER_WINDOW} in 10 minutes, and other changes still count apart`, async () => {
    for (const id of ["111", "112", "113", "211", "212"]) {
      expect(await applyRemove(memberId, (await removalOf({ type: "ad", id }, "deleted", `Reklama ${id.at(-1)}`)).request)).toMatchObject({ ok: true });
    }
    const sixth = await removalOf({ type: "ad", id: "213" }, "deleted", "Reklama 3");
    expect(await applyRemove(memberId, sixth.request)).toEqual({ ok: false, error: "remove_limit" });
    expect(await rowOf(sixth.request.key)).toBeUndefined();
    expect(await applyEdit(memberId, (await editOf({ type: "campaign", id: "100" }, () => ({ name: "Wiosna" }))).request)).toMatchObject({ ok: true });
  });
});

describe("only a member (constitution IV)", () => {
  const base = () => ({ connectionId: nativeId, source: "native" as const, adAccountId: NATIVE, campaignId: "100", objectType: "campaign" as const, objectId: "100", objectName: "Zima", currency: "PLN", idempotencyKey: randomUUID() });
  const kinds = [
    { field: "edit", before: '{"name":"A"}', after: '{"name":"B"}' },
    { field: "copy", before: '{"name":"Zima","adsets":[],"ads":[]}', after: "Kopia" },
    { field: "delete", before: "paused", after: "deleted" },
  ] as const;

  it("lets autopilot make no edit, copy or removal, in code and in the database", async () => {
    for (const kind of kinds) {
      const change = { recommendationId: randomUUID(), target: { type: "campaign", id: "100" }, field: kind.field, decide: () => kind.after, check: async () => null, guard: async () => null };
      await expect(applyAutopilotChange(change as unknown as AutopilotChange)).rejects.toThrow("autopilot only");
      await expect(db.insert(adChange).values({ ...base(), ...kind, actor: "autopilot" })).rejects.toThrow();
    }
    expect(sent).toEqual([]);
  });

  it("lets autopilot only pause and change daily budgets in the database", async () => {
    const row = async (change: { field: "status" | "daily_budget" | "lifetime_budget"; before: string; after: string }, actor: "autopilot" | "member" = "autopilot") => {
      const made = db.insert(adChange).values({ ...base(), ...change, actor, requestedBy: actor === "member" ? memberId : null }).returning({ id: adChange.id });
      const [{ id }] = await made;
      await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(eq(adChange.id, id));
    };
    const resume = { field: "status", before: "paused", after: "active" } as const;
    const lifetime = { field: "lifetime_budget", before: "5000", after: "6000" } as const;
    for (const change of [resume, lifetime]) {
      await expect(row(change)).rejects.toThrow();
      await row(change, "member");
    }
    await row({ field: "status", before: "active", after: "paused" });
    await row({ field: "daily_budget", before: "5000", after: "6000" });
  });

  it("writes no removal its member was not shown, and nothing of a copy outside its row", async () => {
    const auth = { bearer: "t", appsecretProof: "a".repeat(64) };
    const [removal] = await db.insert(adChange).values({ ...base(), ...kinds[2], requestedBy: memberId }).returning({ id: adChange.id });
    await expect(adsWrite(removal.id, auth)).rejects.toThrow(ForbiddenCall);
    const [copy] = await db.insert(adChange).values({ ...base(), objectId: "101", objectType: "adset", ...kinds[1], requestedBy: memberId }).returning({ id: adChange.id });
    await expect(adsWrite(copy.id, { ...auth, step: { source: "102" } })).rejects.toThrow(ForbiddenCall);
    expect(sent).toEqual([]);
    // Only the list of copied objects grows while a copy is pending; nothing is taken back or rewritten.
    const change = (values: Partial<typeof adChange.$inferInsert>, id = copy.id) => db.update(adChange).set(values).where(eq(adChange.id, id)).then(() => "ok", () => "refused");
    expect(await change({ made: { "101": "900" } })).toBe("ok");
    expect(await change({ made: { "111": "901" } })).toBe("refused");
    expect(await change({ after: "Inna", made: { "101": "900", "111": "901" } })).toBe("refused");
    expect(await change({ made: { "100": "900" } }, removal.id)).toBe("refused");
    expect(await change({ state: "failed", made: {} })).toBe("refused");
    expect(await change({ state: "failed", errorCode: "copy_incomplete" })).toBe("ok");
    expect(await change({ made: { "101": "900", "111": "901" } })).toBe("refused");
    await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(inArray(adChange.id, [removal.id]));
  });
});
