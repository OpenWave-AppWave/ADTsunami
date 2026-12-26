import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ad, adAccount, adChange, adset, appSetting, campaign, changePreview, metaConnection } from "@/db/schema";
import { applyChange, CHANGES_PER_WINDOW, changeHistory, previewChange } from "@/lib/ad-changes";
import { applySwitchOn, previewSwitchOn } from "@/lib/ad-switch-on";
import { db } from "@/lib/db";
import { encryptSecret } from "@/lib/secrets";
import { createMember, deactivateMember } from "@/lib/team";

// Feature 032. These tests own the Meta tables; Meta and Zernio are two doors to one stubbed world: a campaign that is
// off, with the ad's own ad set (off), one that runs, and one that is on without an ad that is.
const NATIVE = "4201";
const ZERNIO = "4202";
const [CAMPAIGN, OURS, RUNS, EMPTY] = ["95001", "95101", "95102", "95103"];
const [AD, SIBLING, OTHER, OFF, IDLE] = ["95201", "95202", "95203", "95204", "95205"];
const LEVELS = [AD, OURS, CAMPAIGN];

type Node = { name: string; status: "ACTIVE" | "PAUSED"; delivery?: string; daily?: number; lifetime?: number; left?: number; parent?: string; start?: string; end?: string };
let world: Record<string, Node>;
let writes: string[];
/** More ads than one page holds. */
let cut: boolean;
/** Called before a write lands; what it answers is the answer. */
let onWrite: (id: string, land: () => void) => Response | Promise<Response> | null;
let memberId: string;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const levelOf = (id: string) => (id.startsWith("952") ? "ad" : id.startsWith("951") ? "adset" : "campaign");
const inside = (id: string) => Object.keys(world).filter((k) => world[k].parent === id);
function shown(id: string, account: string) {
  const n = world[id];
  const above = n.parent && world[n.parent];
  const effective = n.delivery ?? (n.status === "ACTIVE" && above && above.status === "PAUSED" ? (levelOf(id) === "ad" ? "ADSET_PAUSED" : "CAMPAIGN_PAUSED") : n.status);
  return {
    id,
    name: n.name,
    account_id: account,
    status: n.status,
    effective_status: effective,
    ...(levelOf(id) !== "campaign" && { campaign_id: CAMPAIGN }),
    ...(levelOf(id) === "ad" && { adset_id: n.parent }),
    ...(levelOf(id) !== "ad" && { daily_budget: String(n.daily ?? 0), lifetime_budget: String(n.lifetime ?? 0), budget_remaining: String(n.left ?? 0) }),
    ...(n.start && { start_time: n.start }),
    ...(n.end && { [levelOf(id) === "campaign" ? "stop_time" : "end_time"]: n.end }),
  };
}
function node(id: string, account: string, fields: string) {
  const sets = levelOf(id) === "campaign" ? inside(id) : [id];
  return {
    ...shown(id, account),
    ...(levelOf(id) === "campaign" && { adsets: { data: sets.map((s) => shown(s, account)) } }),
    ...(fields.includes("ads.limit") && { ads: { data: sets.flatMap(inside).map((a) => shown(a, account)), ...(cut && { paging: { next: "https://graph.facebook.com/next" } }) } }),
  };
}

async function clean() {
  await db.execute(sql`delete from ad_day; delete from adset; delete from ad; delete from campaign_day; delete from campaign; delete from ad_account_reach; delete from ad_account; delete from meta_connection`);
  await db.delete(appSetting).where(eq(appSetting.name, "zernio"));
}

beforeAll(async () => {
  await clean();
  const [native, zernio] = [randomUUID(), randomUUID()];
  await db.insert(metaConnection).values([
    { id: native, kind: "native", label: "Meta app", appId: "1234567890", secret: encryptSecret(JSON.stringify({ appSecret: "0123456789abcdef0123456789abcdef", token: "EAABtoken" }), `meta_connection:${native}:secret`), canWrite: true },
    { id: zernio, kind: "zernio", label: "Zernio", zernioAccountId: "zacc_1" },
  ]);
  await db.insert(appSetting).values({ name: "zernio", value: JSON.stringify({ key: encryptSecret("zernio-key", "app_setting:zernio:key"), last4: "-key", workspaceId: "w", profileId: "p" }) });
  const account = { status: 1, currency: "PLN", timeZone: "Europe/Warsaw", tracked: true };
  await db.insert(adAccount).values([
    { id: NATIVE, name: "Konto", ...account, connectionId: native },
    { id: ZERNIO, name: "Konto Zernio", ...account, connectionId: zernio },
  ]);
});

async function newMember() {
  const member = await createMember(`switch.${randomBytes(4).toString("hex")}@db-test.example`, "Switch Tester", "db-test-password-1234");
  if (!member.ok) throw new Error("member");
  return member.userId;
}

async function put(account: string) {
  await db.delete(ad).where(eq(ad.campaignId, CAMPAIGN));
  await db.delete(adset).where(eq(adset.campaignId, CAMPAIGN));
  await db.delete(campaign).where(eq(campaign.id, CAMPAIGN));
  await db.insert(campaign).values({ id: CAMPAIGN, adAccountId: account, name: "Kampania", status: "paused" });
  await db.insert(adset).values([OURS, RUNS, EMPTY].map((id) => ({ id, adAccountId: account, campaignId: CAMPAIGN, name: world[id].name, ownStatus: world[id].status === "ACTIVE" ? ("active" as const) : ("paused" as const) })));
  await db.insert(ad).values([AD, SIBLING, OTHER, OFF, IDLE].map((id) => ({ id, adAccountId: account, campaignId: CAMPAIGN, adsetId: world[id].parent, name: world[id].name, ownStatus: world[id].status === "ACTIVE" ? ("active" as const) : ("paused" as const) })));
}

beforeEach(async () => {
  world = {
    [CAMPAIGN]: { name: "Kampania", status: "PAUSED" },
    [OURS]: { name: "Nasz zestaw", status: "PAUSED", daily: 5000, parent: CAMPAIGN },
    [RUNS]: { name: "Drugi zestaw", status: "ACTIVE", lifetime: 100000, left: 40000, parent: CAMPAIGN },
    [EMPTY]: { name: "Zestaw bez reklam", status: "ACTIVE", daily: 9900, parent: CAMPAIGN },
    [AD]: { name: "Nasza reklama", status: "PAUSED", parent: OURS },
    [SIBLING]: { name: "Sąsiadka", status: "ACTIVE", parent: OURS },
    [OTHER]: { name: "Inna", status: "ACTIVE", parent: RUNS },
    [OFF]: { name: "Wstrzymana", status: "PAUSED", parent: RUNS },
    [IDLE]: { name: "Też wstrzymana", status: "PAUSED", parent: EMPTY },
  };
  writes = [];
  cut = false;
  onWrite = () => null;
  memberId = await newMember();
  await put(NATIVE);
  vi.stubGlobal("fetch", async (input: URL, init: RequestInit) => {
    const url = new URL(input);
    const native = url.hostname.includes("facebook");
    const id = url.pathname.match(/\/(95\d+)/)?.[1];
    if (!id) return json({ platformAdAccountId: `act_${ZERNIO}`, currency: "PLN" });
    if (init.method !== "GET") {
      const status = native ? new URLSearchParams(String(init.body)).get("status") : JSON.parse(String(init.body)).status.toUpperCase();
      writes.push(`${id} ${status}`);
      const land = () => void (world[id].status = status);
      const answer = await onWrite(id, land);
      if (answer) return answer;
      land();
      return json({ success: true });
    }
    const fields = url.searchParams.get("fields") ?? "";
    if (native) return json(node(id, NATIVE, fields));
    return url.pathname.endsWith("live-status") ? json({ configuredStatus: world[id].status, platformStatus: shown(id, ZERNIO).effective_status, statusReadAt: "now" }) : json({ platformFields: node(id, ZERNIO, fields) });
  });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await clean();
  await db.$client.end();
});

const rows = () => db.select().from(adChange).where(eq(adChange.requestedBy, memberId)).orderBy(adChange.requestedAt);
/** Other changes of the member. */
async function takeRoom(n: number) {
  const [{ connectionId }] = await db.select({ connectionId: adAccount.connectionId }).from(adAccount).where(eq(adAccount.id, NATIVE));
  await db.insert(adChange).values(
    Array.from({ length: n }, () => ({ connectionId: connectionId as string, source: "native" as const, adAccountId: NATIVE, objectType: "ad" as const, objectId: randomUUID(), objectName: "x", field: "status" as const, before: "active", after: "paused", requestedBy: memberId, idempotencyKey: randomUUID() })),
  );
}
async function previewed(member = memberId) {
  const preview = await previewSwitchOn(member, AD);
  if (!preview.ok) throw new Error(preview.error);
  return preview;
}
const confirm = async (key: string) => {
  const result = await applySwitchOn(memberId, { key, id: AD });
  if (!result.ok) throw new Error(result.error);
  return result;
};
const states = (result: { steps: { state: string }[] }) => result.steps.map((s) => s.state);
const refuse = async () => json({ error: { message: "no", type: "OAuthException", code: 100 } }, 400);
const names = (list: { name: string }[]) => list.map((o) => o.name).sort();

describe.each([
  ["natively", NATIVE],
  ["through Zernio", ZERNIO],
])("switching an ad on with what holds it back, %s", (_, account) => {
  beforeEach(() => put(account));

  it("shows all of it and writes nothing; then the ad, its ad set and the campaign go on in that order, each a change of its own", async () => {
    const preview = await previewed();
    expect(preview).toMatchObject({ currency: "PLN", blocked: null, heldBy: [], start: null, end: null, accountOff: false });
    expect(preview.levels.map((l) => [l.type, l.on])).toEqual([["ad", false], ["adset", false], ["campaign", false]]);
    // The budgets of the two ad sets with an ad that starts, not of the one whose ads are all off.
    expect(preview.spends?.budgets).toEqual([
      { id: OURS, daily: "5000", lifetime: null, left: null },
      { id: RUNS, daily: null, lifetime: "100000", left: "40000" },
    ]);
    expect(names(preview.others)).toEqual(["Inna", "Sąsiadka"]);
    expect(writes).toEqual([]);

    const result = await confirm(preview.key);
    expect(result).toMatchObject({ runs: "yes", heldBy: [] });
    expect(states(result)).toEqual(["on", "on", "on"]);
    expect(writes).toEqual(LEVELS.map((id) => `${id} ACTIVE`));
    expect((await rows()).map((r) => [r.objectId, r.field, r.before, r.after, r.state, r.readBack])).toEqual(LEVELS.map((id) => [id, "status", "paused", "active", "applied", "active"]));
    // The same confirmation again: the stored result, and nothing more is sent.
    expect(await confirm(preview.key)).toEqual(result);
    expect(writes).toHaveLength(3);
  });

  it.each([0, 1, 2])("stops where step %i is refused, sends nothing after it, and goes on from there after a new look", async (at) => {
    onWrite = (id) => (id === LEVELS[at] ? refuse() : null);
    const preview = await previewed();
    const result = await confirm(preview.key);
    expect(states(result)).toEqual([...Array(at).fill("on"), "failed", ...Array(2 - at).fill("left")]);
    expect(result).toMatchObject({ runs: "no" });
    expect(result.steps[at].error).toBe("change_refused");
    expect(writes).toHaveLength(at + 1);
    // Asked again with the same key, it does not carry on by itself.
    onWrite = () => null;
    expect(await confirm(preview.key)).toEqual(result);
    expect(writes).toHaveLength(at + 1);
    const rest = await previewed();
    expect(rest.levels.filter((l) => !l.on).map((l) => l.id)).toEqual(LEVELS.slice(at));
    expect((await confirm(rest.key)).runs).toBe("yes");
  });

  it.each([0, 1, 2])("stops where nobody knows the outcome of step %i", async (at) => {
    onWrite = (id) => {
      if (id === LEVELS[at]) throw new TypeError("no answer");
      return null;
    };
    const result = await confirm((await previewed()).key);
    expect(states(result)).toEqual([...Array(at).fill("on"), "unsure", ...Array(2 - at).fill("left")]);
    expect(result.steps[at].error).toBe("change_unknown");
    // The last one starts the spending, so without its answer nobody may say that nothing is spent.
    expect(result.runs).toBe(at === 2 ? "unknown" : "no");
    expect(writes).toHaveLength(at + 1);
  });

  it.each([
    ["another ad is switched on", () => void (world[OFF].status = "ACTIVE"), "changed_meanwhile"],
    ["another ad is paused", () => void (world[OTHER].status = "PAUSED"), "changed_meanwhile"],
    ["a budget changes", () => void (world[OURS].daily = 6000), "resume_budget_changed"],
  ])("does not start the spending when %s before the last step", async (_name, change, error) => {
    onWrite = (id, land) => {
      if (id !== OURS) return null;
      land();
      change();
      return json({ success: true });
    };
    const result = await confirm((await previewed()).key);
    expect(states(result)).toEqual(["on", "on", "failed"]);
    expect(result.steps[2].error).toBe(error);
    expect(result.runs).toBe("no");
    expect(writes).not.toContain(`${CAMPAIGN} ACTIVE`);
  });

  const [soon, later] = [9, 20].map((days) => new Date(Date.now() + days * 864e5).toISOString());
  it.each([
    ["the start is moved to now", (): unknown => Object.assign(world[OURS], { start: soon }), () => void (world[OURS].start = "2025-01-01T00:00:00+0000")],
    ["the end is moved away", (): unknown => Object.assign(world[OURS], { end: soon }), () => void (world[OURS].end = later)],
    ["Meta accepts another ad it had rejected", (): unknown => Object.assign(world[OTHER], { delivery: "DISAPPROVED" }), () => void delete world[OTHER].delivery],
  ])("does not start the spending when %s before the last step", async (_name, before, change) => {
    before();
    onWrite = (id, land) => {
      if (id !== OURS) return null;
      land();
      change();
      return json({ success: true });
    };
    const result = await confirm((await previewed()).key);
    expect(states(result)).toEqual(["on", "on", "failed"]);
    expect(result.steps[2].error).toBe("changed_meanwhile");
    expect(writes).not.toContain(`${CAMPAIGN} ACTIVE`);
  });

  it("goes on when its own step only brings to light that Meta had rejected another ad", async () => {
    onWrite = (id, land) => {
      if (id !== OURS) return null;
      land();
      world[SIBLING].delivery = "DISAPPROVED";
      return json({ success: true });
    };
    expect((await confirm((await previewed()).key)).runs).toBe("yes");
  });

  it("cannot be confirmed while Meta lists only some of the ads", async () => {
    cut = true;
    const preview = await previewed();
    expect(preview).toMatchObject({ blocked: "too_many_ads", spends: null });
    expect(await applySwitchOn(memberId, { key: preview.key, id: AD })).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);
  });
});

describe("one confirmation", () => {
  it("does nothing for somebody else, for another ad and without a preview", async () => {
    const { key } = await previewed();
    expect(await applySwitchOn(await newMember(), { key, id: AD })).toEqual({ ok: false, error: "preview_expired" });
    expect(await applySwitchOn(memberId, { key, id: SIBLING })).toEqual({ ok: false, error: "preview_expired" });
    expect(await applySwitchOn(memberId, { key: randomUUID(), id: AD })).toEqual({ ok: false, error: "preview_expired" });
    expect(writes).toEqual([]);
  });

  it("sends each step once for a double click and for two tabs", async () => {
    const [one, two] = [await previewed(), await previewed()];
    const answers = await Promise.all([one.key, one.key, two.key].map((key) => applySwitchOn(memberId, { key, id: AD })));
    expect(answers.slice(0, 2).filter((a) => !a.ok)).toEqual([{ ok: false, error: "change_in_progress" }]);
    expect(writes).toEqual(LEVELS.map((id) => `${id} ACTIVE`));
    expect(answers.map((a) => a.ok && a.runs).sort()).toEqual([false, "unknown", "yes"]);
  });

  it.each([
    ["another tab", false, AD, "change_in_progress"],
    ["another tab", false, OURS, "changed_meanwhile"],
    ["another member", true, AD, "change_in_progress"],
    ["another member", true, OURS, "changed_meanwhile"],
  ])("never says that nothing is spent while the run of %s goes on (member: %s, at %s)", async (_who, member, at, error) => {
    const second = member ? await newMember() : memberId;
    const [one, two] = [await previewed(), await previewed(second)];
    let [reached, go] = [() => {}, () => {}];
    const there = new Promise<void>((resolve) => (reached = resolve));
    const gate = new Promise<void>((resolve) => (go = resolve));
    onWrite = async (id, land) => {
      if (id === at) {
        reached();
        await gate;
      }
      land();
      return json({ success: true });
    };
    const first = confirm(one.key);
    await there;
    const lost = await applySwitchOn(second, { key: two.key, id: AD });
    go();
    expect(lost).toMatchObject({ ok: true, runs: "unknown", steps: [{ error }, { state: "left" }, { state: "left" }] });
    expect((await first).runs).toBe("yes");
    expect(writes).toEqual(LEVELS.map((id) => `${id} ACTIVE`));
  });

  it("goes to its end when it was confirmed in the last moment of its preview", async () => {
    const { key } = await previewed();
    await db.update(changePreview).set({ expiresAt: sql`now() + interval '2 seconds'` }).where(eq(changePreview.memberId, memberId));
    onWrite = async (id, land) => {
      if (id === AD) await new Promise((resolve) => setTimeout(resolve, 2100));
      land();
      return json({ success: true });
    };
    expect((await confirm(key)).runs).toBe("yes");
  });

  it("keeps a result when a step breaks off", async () => {
    const { key } = await previewed();
    onWrite = async (_id, land) => {
      land();
      await db.execute(sql`alter table ad_change rename to ad_change_away`);
      return json({ success: true });
    };
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await applySwitchOn(memberId, { key, id: AD }).catch(() => null);
    quiet.mockRestore();
    await db.execute(sql`alter table ad_change_away rename to ad_change`);
    await db.update(adChange).set({ state: "failed", errorCode: "interrupted" }).where(and(eq(adChange.requestedBy, memberId), eq(adChange.state, "pending")));
    expect(result).toMatchObject({ ok: true, runs: "no", steps: [{ state: "unsure", error: "interrupted" }, { state: "left" }, { state: "left" }] });
    expect(await confirm(key)).toEqual(result);
    expect(writes).toEqual([`${AD} ACTIVE`]);
  });

  it("stops before the next step once the member's access ended, and a sign-out stops nothing", async () => {
    const actor = await newMember();
    let signedIn = true;
    onWrite = (id) => {
      if (id === AD) signedIn = false;
      return null;
    };
    const { key } = await previewed();
    const allowed = async () => signedIn;
    expect(await applySwitchOn(memberId, { key, id: AD }, allowed)).toMatchObject({ ok: true, runs: "yes" });

    for (const id of LEVELS) world[id].status = "PAUSED";
    writes = [];
    onWrite = async (id, land) => {
      if (id !== AD) return null as never;
      land();
      await deactivateMember(actor, memberId);
      return json({ success: true });
    };
    const result = await confirm((await previewed()).key);
    expect(states(result)).toEqual(["on", "failed", "left"]);
    expect(result).toMatchObject({ runs: "no", steps: [{}, { error: "unauthorized" }, {}] });
    expect(writes).toEqual([`${AD} ACTIVE`]);
  });

  it("counts its steps in the member's limit: refused at the start without room for all, stopped when the room goes meanwhile", async () => {
    await takeRoom(CHANGES_PER_WINDOW - 3);
    const { key } = await previewed();
    onWrite = async (id, land) => {
      land();
      if (id === AD) await takeRoom(2);
      return json({ success: true });
    };
    const result = await confirm(key);
    expect(states(result)).toEqual(["on", "failed", "left"]);
    expect(result.steps[1].error).toBe("change_limit");
    expect(writes).toEqual([`${AD} ACTIVE`]);
    expect(await previewSwitchOn(memberId, AD)).toEqual({ ok: false, error: "change_limit" });
  });

  it("sends nothing when the room for all of it went after the preview", async () => {
    const { key } = await previewed();
    await takeRoom(CHANGES_PER_WINDOW - 2);
    expect(await applySwitchOn(memberId, { key, id: AD })).toEqual({ ok: false, error: "change_limit" });
    expect(writes).toEqual([]);
  });
});

describe("what the dialog says", () => {
  it("asks only for what is off, and takes a shared campaign budget as the one that is spent", async () => {
    Object.assign(world[CAMPAIGN], { status: "ACTIVE", daily: 20000 });
    for (const id of [OURS, RUNS, EMPTY]) Object.assign(world[id], { daily: undefined, lifetime: undefined });
    world[AD].status = "ACTIVE";
    const preview = await previewed();
    expect(preview.levels.map((l) => l.on)).toEqual([true, false, true]);
    expect(preview.spends).toMatchObject({ from: "campaign", budgets: [{ id: CAMPAIGN, daily: "20000" }] });
    // Ads of the running ad set run already.
    expect(names(preview.others)).toEqual(["Sąsiadka"]);
    expect((await confirm(preview.key)).runs).toBe("yes");
    expect(writes).toEqual([`${OURS} ACTIVE`]);
  });

  it("names the dates, the review, an account that shows no ads and the other ads Meta rejected, as such", async () => {
    const [start, end] = [new Date(Date.now() + 864e5), new Date(Date.now() + 9 * 864e5)].map((d) => d.toISOString());
    Object.assign(world[OURS], { start, end: new Date(Date.now() + 20 * 864e5).toISOString() });
    Object.assign(world[CAMPAIGN], { start: "2024-01-01T00:00:00+0000", end });
    world[AD].delivery = "PENDING_REVIEW";
    world[OTHER].delivery = "DISAPPROVED";
    await db.update(adAccount).set({ status: 2 }).where(eq(adAccount.id, NATIVE));
    const preview = await previewed();
    await db.update(adAccount).set({ status: 1 }).where(eq(adAccount.id, NATIVE));
    expect(preview).toMatchObject({ start, end, heldBy: ["in_review"], accountOff: true, blocked: null });
    expect(preview.others).toEqual([
      { id: SIBLING, name: "Sąsiadka", rejected: false },
      { id: OTHER, name: "Inna", rejected: true },
    ]);
    expect(await confirm(preview.key)).toMatchObject({ runs: "yes", heldBy: ["in_review"] });
  });

  it("says that an ended ad does not run, and what starts all the same", async () => {
    world[OURS].end = "2025-01-01T00:00:00+0000";
    const preview = await previewed();
    expect(preview).toMatchObject({ heldBy: ["ended"], blocked: null, spends: { budgets: [{ id: RUNS }] } });
    expect(names(preview.others)).toEqual(["Inna"]);
  });

  it("does not say that nothing is spent when somebody else switched the campaign on meanwhile", async () => {
    onWrite = (id, land) => {
      if (id !== OURS) return null;
      land();
      world[CAMPAIGN].status = "ACTIVE";
      return json({ success: true });
    };
    const result = await confirm((await previewed()).key);
    expect(states(result)).toEqual(["on", "on", "failed"]);
    expect(result.runs).toBe("yes");
    expect(writes).toHaveLength(2);
  });

  it.each([
    ["has no answer", () => Promise.reject(new TypeError("no answer"))],
    ["still shows the old value", async () => json({ success: true })],
  ])("does not say that the ad waits for its campaign when the campaign's step %s, until a sync read it", async (_name, answer) => {
    onWrite = (id) => (id === CAMPAIGN ? answer() : null);
    await db.update(adAccount).set({ lastSyncedAt: new Date(Date.now() - 60_000), syncRequestedAt: null }).where(eq(adAccount.id, NATIVE));
    expect((await confirm((await previewed()).key)).runs).toBe("unknown");
    const told = async () => {
      const history = await changeHistory({ objectIds: LEVELS, memberId });
      return { waits: history.filter((r) => r.startsWithCampaign).map((r) => r.objectId), unsettled: history.filter((r) => r.unsettled).map((r) => r.objectId) };
    };
    expect(await told()).toEqual({ waits: [], unsettled: [CAMPAIGN] });
    // A sync that had begun before the change ends: it may have read the campaign too early.
    await db.update(adAccount).set({ lastSyncedAt: new Date(Date.now() + 1000) }).where(eq(adAccount.id, NATIVE));
    expect(await told()).toEqual({ waits: [], unsettled: [CAMPAIGN] });
    await db.update(adAccount).set({ syncRequestedAt: null }).where(eq(adAccount.id, NATIVE));
    expect(await told()).toEqual({ waits: [AD], unsettled: [] });
  });

  it("keeps a change settled that a later sync has read, whatever is asked for after it", async () => {
    onWrite = (id) => (id === CAMPAIGN ? json({ success: true }) : null);
    await confirm((await previewed()).key);
    const [last] = (await rows()).filter((r) => r.objectId === CAMPAIGN);
    const open = async () => (await changeHistory({ objectIds: [CAMPAIGN], memberId })).filter((r) => r.unsettled).length;
    const at = (minutes: number) => new Date(last.requestedAt.getTime() + minutes * 60_000);
    // This one may have begun before the change; the next one cannot have.
    await db.update(adAccount).set({ lastSyncedAt: at(1), syncRequestedAt: at(2) }).where(eq(adAccount.id, NATIVE));
    expect(await open()).toBe(1);
    await db.update(adAccount).set({ lastSyncedAt: at(60), syncRequestedAt: at(61) }).where(eq(adAccount.id, NATIVE));
    expect(await open()).toBe(0);
  });

  it("still says that nobody knows after another try that sent nothing, until a change is read back", async () => {
    await db.update(adAccount).set({ lastSyncedAt: null, syncRequestedAt: null }).where(eq(adAccount.id, NATIVE));
    onWrite = (id) => (id === CAMPAIGN ? json({ success: true }) : null);
    await confirm((await previewed()).key);
    const told = async () => {
      const history = await changeHistory({ objectIds: LEVELS, memberId });
      return { waits: history.some((r) => r.startsWithCampaign), unsettled: history.some((r) => r.objectId === CAMPAIGN && r.unsettled) };
    };
    const again = async (after: "active" | "paused") => {
      const preview = await previewChange(memberId, { type: "campaign", id: CAMPAIGN });
      if (!preview.ok) throw new Error(preview.error);
      return () => applyChange(memberId, { key: preview.preview.key, type: "campaign", id: CAMPAIGN, field: "status", before: after === "active" ? "paused" : "active", after });
    };
    const sent = writes.length;
    const retry = await again("active");
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", async () => json({ error: { message: "odd", type: "OAuthException", code: 100 } }, 400));
    expect(await retry()).toMatchObject({ ok: false });
    vi.stubGlobal("fetch", answering);
    expect(writes).toHaveLength(sent);
    expect(await told()).toEqual({ waits: false, unsettled: true });

    onWrite = () => null;
    expect(await (await again("active"))()).toMatchObject({ ok: true, readBack: "active" });
    expect(await (await again("paused"))()).toMatchObject({ ok: true, readBack: "paused" });
    expect(await told()).toEqual({ waits: true, unsettled: false });
  });

  it("says in the history that whoever switches the campaign on starts the ad too, while that is so", async () => {
    onWrite = (id) => (id === CAMPAIGN ? refuse() : null);
    await confirm((await previewed()).key);
    const told = async () => (await changeHistory({ objectIds: LEVELS, memberId })).filter((r) => r.startsWithCampaign).map((r) => r.objectId);
    expect(await told()).toEqual([AD]);
    await db.update(campaign).set({ status: "active" }).where(and(eq(campaign.id, CAMPAIGN), inArray(campaign.status, ["paused"])));
    expect(await told()).toEqual([]);
  });
});
