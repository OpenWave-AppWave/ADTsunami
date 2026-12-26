import { afterEach, describe, expect, it, vi } from "vitest";
import type { HttpResult } from "./ads-http";
import { adAccountCurrency, adIdentities, adJob, campaignDays, classifyZernioError, createConnection, deleteAccount, formLeads, insightsReach, keyProblem, listAdAccounts, listLeads, liveAdsets, liveCampaigns, pageLeadForms, searchAdLibrary, storedAds } from "./zernio";

afterEach(() => vi.unstubAllGlobals());

const fail = (status: number, code: string, headers: Record<string, string> = {}, details?: object): HttpResult => ({
  ok: true,
  status,
  body: { error: { code, type: "x", message: "m", retryable: false, ...(details && { details }) } },
  headers: new Headers(headers),
});
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("classifyZernioError", () => {
  it("maps keys, Meta logins, limits, billing and outages", () => {
    expect(classifyZernioError(fail(401, "invalid_credentials"))).toEqual({ kind: "auth", scope: "connection", code: "zernio_key_refused" });
    expect(classifyZernioError(fail(409, "reconnect_required"))).toEqual({ kind: "auth", scope: "connection", code: "reconnect_required" });
    expect(classifyZernioError(fail(403, "insufficient_permissions"))).toEqual({ kind: "auth", scope: "connection", code: "zernio_key_scope" });
    expect(classifyZernioError({ ok: true, status: 400, headers: new Headers(), body: { error: { code: "invalid_field_value", param: "hostedSelection" } } })).toEqual({ kind: "invalid", code: "zernio_invalid_field_value_hostedselection" });
    expect(classifyZernioError(fail(402, "payment_required"))).toEqual({ kind: "invalid", code: "zernio_payment_required" });
    expect(classifyZernioError(fail(403, "ads_allowance_exceeded"))).toEqual({ kind: "invalid", code: "zernio_payment_required" });
    expect(classifyZernioError(fail(403, "usage_limit_reached"))).toEqual({ kind: "invalid", code: "zernio_usage_limit_reached" });
    expect(classifyZernioError(fail(503, "temporarily_unavailable")).kind).toBe("transient");
    for (const code of ["bad\0code", "two\nlines"]) expect([classifyZernioError(fail(400, code)), classifyZernioError(fail(500, code))]).toEqual([{ kind: "invalid", code: "zernio_http_400" }, { kind: "transient", code: "zernio_http_500" }]);
  });

  it("names a failed ad job by a plain code only", async () => {
    vi.stubGlobal("fetch", async () => json({ id: "job_1", status: "failed", result: null, errors: [{ code: "bad\0code", details: { left: 1 } }] }));
    expect(await adJob("k", "job_1")).toMatchObject({ ok: true, value: { status: "failed", error: "zernio_job_failed", details: { left: 1 } } });
  });

  it("waits as long as a 429 says (seconds, HTTP date or Zernio's hint), clamped", () => {
    expect(classifyZernioError(fail(429, "rate_limited", { "retry-after": "900" }), 0)).toEqual({ kind: "rate_limited", until: new Date(900_000) });
    expect(classifyZernioError(fail(429, "rate_limited", {}, { retryAfterSeconds: 1200 }), 0)).toEqual({ kind: "rate_limited", until: new Date(1_200_000) });
    expect(classifyZernioError(fail(429, "rate_limited", { "retry-after": new Date(3_600_000).toUTCString() }), 0)).toEqual({ kind: "rate_limited", until: new Date(3_600_000) });
  });
});

describe("keyProblem", () => {
  const info = { workspaceId: "w", readWrite: true, scope: "full", profileIds: [], disabledGroups: [] };
  it("needs a read-write key with accounts and ads allowed and our profile in scope", () => {
    expect(keyProblem(info, "p1")).toBeNull();
    expect(keyProblem({ ...info, readWrite: false })).toBe("zernio_key_read_only");
    expect(keyProblem({ ...info, disabledGroups: ["ads"] })).toBe("zernio_key_scope");
    expect(keyProblem({ ...info, scope: "profiles", profileIds: ["p2"] }, "p1")).toBe("zernio_key_scope");
    expect(keyProblem({ ...info, scope: "profiles", profileIds: ["p1"] }, "p1")).toBeNull();
  });
});

describe("createConnection", () => {
  it("asks for business login with advertiser rights and only returns a login page on an allowed host", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ id: "conn_1", status: "awaiting_authorization", authUrl: "https://zernio.com/connect/abc" }, 201);
    });
    expect(await createConnection("k", "prof_1", "http://localhost:3001/api/zernio/callback?state=s")).toEqual({ ok: true, value: { id: "conn_1", authUrl: "https://zernio.com/connect/abc" } });
    expect(bodies[0]).toMatchObject({ platform: "metaads", profileId: "prof_1", loginMode: "business", permissionLevel: "advertise" });
    // Zernio answers 400 invalid_field_value (param hostedSelection) when it is sent with a business login.
    expect(bodies[0]).not.toHaveProperty("hostedSelection");
    vi.stubGlobal("fetch", async () => json({ id: "conn_1", status: "awaiting_authorization", authUrl: "https://evil.example/phish" }, 201));
    expect(await createConnection("k", "prof_1", "x")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
  });
});

describe("personal logins and removal", () => {
  it("a personal login forces a fresh Meta login instead of reusing the profile's old one", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return json({ id: "conn_2", status: "awaiting_authorization", authUrl: "https://zernio.com/connect/p" }, 201);
    });
    await createConnection("k", "prof_2", "http://localhost:3001/api/zernio/callback?state=s", "personal");
    expect(bodies[0]).toMatchObject({ access: "ads_only", hostedSelection: true, pickAdAccounts: true, force: true });
  });

  it("disconnects a login with DELETE /accounts/{id}; one already gone counts as done", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return json({ error: { code: "not_found" } }, 404);
    });
    expect(await deleteAccount("k", "zacc_1")).toEqual({ ok: true, value: null });
    expect(calls[0]).toMatch(/^DELETE .*\/accounts\/zacc_1$/);
    vi.stubGlobal("fetch", async () => json({ error: { code: "internal_error" } }, 500));
    expect((await deleteAccount("k", "zacc_1")).ok).toBe(false);
    expect(await deleteAccount("k", "../profiles")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_id" } });
  });

  it("reads an ad account's currency without guessing one", async () => {
    vi.stubGlobal("fetch", async () => json({ platformAdAccountId: "act_77", currency: null }));
    expect(await adAccountCurrency("k", "77")).toEqual({ ok: true, value: null });
    vi.stubGlobal("fetch", async () => json({ platformAdAccountId: "act_77", currency: "PLN" }));
    expect(await adAccountCurrency("k", "77")).toEqual({ ok: true, value: "PLN" });
    vi.stubGlobal("fetch", async () => json({ platformAdAccountId: "act_78", currency: "PLN" }));
    expect(await adAccountCurrency("k", "77")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
  });
});

describe("listAdAccounts", () => {
  it("lists one connection's ad accounts inside our profile, without lifetime spend", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(url.toString());
      return json({ data: [{ id: "z1", platform: "facebook", platformAdAccountId: "act_77", name: "Shop", currency: "PLN", timezone: "Europe/Warsaw", status: "ACTIVE" }], pagination: { hasMore: false } });
    });
    const result = await listAdAccounts("k", "prof_1", "acc_1");
    expect(result).toEqual({ ok: true, value: [{ id: "77", name: "Shop", status: 1, disableReason: 0, currency: "PLN", timeZone: "Europe/Warsaw", amountSpentMinor: null, spendCapMinor: null }] });
    expect(urls[0]).toContain("profileId=prof_1");
    expect(urls[0]).toContain("connectionId=acc_1");
  });

  it("guesses neither the currency nor the time zone Zernio does not report", async () => {
    vi.stubGlobal("fetch", async () => json({ data: [{ platformAdAccountId: "act_77", name: "Shop", currency: null, timezone: "Nowhere/Here" }] }));
    const result = await listAdAccounts("k", "prof_1", "acc_1");
    expect(result.ok && result.value).toMatchObject([{ currency: null, timeZone: null }]);
  });
});

describe("an answer with more than was asked for", () => {
  it("is refused whole, and so is a list that never ends", async () => {
    const item = { platformCampaignId: "1", dailyBudget: 100, platformCampaignStatus: "ACTIVE" };
    vi.stubGlobal("fetch", async () => json({ data: Array(501).fill(item) }));
    expect(await liveCampaigns("k", "acc_1", "42")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
    vi.stubGlobal("fetch", async () => json({ data: [item], pagination: { hasMore: true, nextCursor: "c" } }));
    expect(await liveCampaigns("k", "acc_1", "42")).toEqual({ ok: false, error: { kind: "invalid", code: "too_many_pages" } });
  });

  it("is refused when it announces more without the way to it; leads read so far are kept, with more to come", async () => {
    vi.stubGlobal("fetch", async () => json({ data: [], pagination: { hasMore: true, nextCursor: null } }));
    const broken = { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    expect(await liveCampaigns("k", "acc_1", "42")).toEqual(broken);
    expect(await liveAdsets("k", "acc_1", "42")).toEqual(broken);
    expect(await listAdAccounts("k", "prof_1", "acc_1")).toEqual(broken);
    expect(await campaignDays("k", "acc_1", "56", "2026-12-01", "2026-12-01")).toEqual(broken);
    expect(await listLeads("k", { since: 100 })).toEqual({ ok: true, value: { leads: [], more: true } });
  });
});

describe("formLeads", () => {
  const lead = { platform: "meta", leadgenId: "991", formId: "3001", accountId: "acc_1", adId: "120", createdTime: "2026-12-05T01:17:29+0000" };

  it("reads one form through a Page across pages and says when Zernio read it live", async () => {
    const urls: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(new URL(url));
      return urls.length === 1
        ? json({ data: [lead], pagination: { hasMore: true, nextCursor: "c2" }, meta: { source: "live" } })
        : json({ data: [{ ...lead, leadgenId: "992" }, { broken: true }], pagination: { hasMore: false }, meta: { source: "live" } });
    });
    const result = await formLeads("k", "acc_1", "4001", "3001", { since: 100, until: 200 });
    expect(result.ok && result.value.leads.map((l) => l.leadgenId)).toEqual(["991", "992"]);
    expect(result.ok && [result.value.live, result.value.skipped]).toEqual([true, 1]);
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ accountId: "acc_1", pageId: "4001", formId: "3001", since: "100", until: "201", limit: "100" });
    expect(urls[1].searchParams.get("cursor")).toBe("c2");
  });

  it("says of a window without leads whether Meta was asked, and closes it after its last second", async () => {
    const urls: URL[] = [];
    let source = "live";
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(new URL(url));
      return json({ data: [], pagination: { hasMore: false, nextCursor: null }, meta: { source } });
    });
    expect(await formLeads("k", "acc_1", "4001", "3001", { since: 100, until: 199 })).toEqual({ ok: true, value: { leads: [], live: true } });
    source = "stored";
    expect(await formLeads("k", "acc_1", "4001", "3001", { since: 200 })).toEqual({ ok: true, value: { leads: [], live: false } });
    // The next window starts at the second this one, whose end Zernio leaves out, stopped before.
    expect([urls[0].searchParams.get("until"), urls[1].searchParams.get("since"), urls[1].searchParams.has("until")]).toEqual(["200", "200", false]);
  });

  it("past the page limit answers what it read and says there is more", async () => {
    vi.stubGlobal("fetch", async () => json({ data: [lead, { ...lead, accountId: "acc\u0000" }], pagination: { hasMore: true, nextCursor: "c" } }));
    const form = await formLeads("k", "acc_1", "4001", "3001", { since: 100 });
    // The lead with an account id that is not one is left out.
    expect(form.ok && [form.value.leads.length, form.value.more]).toEqual([20, true]);
    const all = await listLeads("k", { since: 100, until: 200 });
    expect(all.ok && [all.value.leads.length, all.value.more]).toEqual([20, true]);
  });

  it("follows a cursor given without a word on whether there is more, and keeps a lead from a place we do not know", async () => {
    let n = 0;
    vi.stubGlobal("fetch", async () => json(n++ ? { data: [{ ...lead, leadgenId: "992" }] } : { data: [{ ...lead, publisherPlatform: "messenger" }], pagination: { nextCursor: "c2" } }));
    const result = await formLeads("k", "acc_1", "4001", "3001", { since: 100 });
    expect(result.ok && [result.value.leads.map((l) => [l.leadgenId, l.publisherPlatform ?? null]), result.value.skipped]).toEqual([[["991", null], ["992", null]], undefined]);
  });

  it("asks for no list of forms or names once the time is up", async () => {
    const fetched = vi.fn(async () => json({ data: [], pages: [] }));
    vi.stubGlobal("fetch", fetched);
    const late = { deadline: Date.now() - 1 };
    const error = { ok: false, error: { kind: "transient", code: "deadline" } };
    expect(await pageLeadForms("k", "acc_1", "4001", late)).toEqual(error);
    expect(await adIdentities("k", "acc_1", "1001", late)).toEqual(error);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("names a Page the login was not granted", async () => {
    vi.stubGlobal("fetch", async () => json({ error: { code: "invalid_field_value", param: "pageId", type: "x", message: "m" } }, 400));
    expect(await formLeads("k", "acc_1", "4009", "3001", { since: 100 })).toEqual({ ok: false, error: { kind: "invalid", code: "zernio_invalid_field_value_pageid" } });
  });
});

describe("campaignDays", () => {
  it("parses Meta's rows from the raw query and follows Zernio's cursor", async () => {
    let call = 0;
    vi.stubGlobal("fetch", async () =>
      json(
        ++call === 1
          ? { data: [{ campaign_id: "9", campaign_name: "A", ad_id: "91", spend: "3.10", impressions: "10", clicks: "1", date_start: "2026-12-01" }], pagination: { hasMore: true, nextCursor: "n" } }
          : { data: [], pagination: { hasMore: false } },
      ),
    );
    const result = await campaignDays("k", "acc_1", "55", "2026-12-01", "2026-12-01");
    expect(result.ok && result.value.rows.map((r) => [r.campaignId, r.spend])).toEqual([["9", "3.10"]]);
    expect(call).toBe(2);
  });
});

describe("insightsReach", () => {
  it("reads a level of a whole period page by page, the account under its own id", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_: URL, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      const more = body.level === "ad" && !body.cursor;
      return json({ data: [{ ad_id: body.cursor ? "2" : "1", reach: 10, impressions: 20, unique_outbound_clicks: [{ action_type: "outbound_click", value: "3" }] }], pagination: { nextCursor: more ? "c1" : null, hasMore: more } });
    });
    const figures = { reach: 10, impressions: 20, spend: 0, uniqueOutboundClicks: 3 };
    expect(await insightsReach("key", "acc_1", "7788", "ad", "2026-12-01", "2026-12-07")).toEqual({ ok: true, value: { objects: { "1": figures, "2": figures } } });
    expect(await insightsReach("key", "acc_1", "7788", "account", "2026-12-01", "2026-12-07")).toEqual({ ok: true, value: { objects: { "7788": figures } } });
    expect(bodies.map((b) => (b.fields as string[]).join())).toEqual(["ad_id,reach,impressions,spend,unique_outbound_clicks", "ad_id,reach,impressions,spend,unique_outbound_clicks", "reach,impressions,spend,unique_outbound_clicks"]);
  });
});

describe("live ad sets and stored ads (feature 022)", () => {
  it("reads ad sets with budgets in whole units and the own switch from configuredStatus", async () => {
    vi.stubGlobal("fetch", async () =>
      json({ data: [{ platformAdSetId: "1", adSetName: null, platformCampaignId: "9", platformAdSetStatus: "CAMPAIGN_PAUSED", configuredStatus: "ACTIVE", status: "paused", dailyBudget: 50.5, lifetimeBudget: null, schedule: { startDate: "2026-12-01T00:00:00Z", endDate: "2026-12-31T22:59:00Z" } }, { platformAdSetId: "2", adSetName: "B", platformCampaignId: "9", platformAdSetStatus: "ACTIVE", configuredStatus: "ACTIVE", dailyBudget: 1, lifetimeBudget: null, schedule: "soon" }], pagination: { nextCursor: null, hasMore: false } }),
    );
    expect(await liveAdsets("k", "acc_1", "42")).toEqual({ ok: true, value: [{ id: "1", name: "1", campaignId: "9", ownStatus: "active", effectiveStatus: "CAMPAIGN_PAUSED", dailyBudget: "50.50", lifetimeBudget: null, endTime: new Date("2026-12-31T22:59:00Z") }, { id: "2", name: "B", campaignId: "9", ownStatus: "active", effectiveStatus: "ACTIVE", dailyBudget: "1.00", lifetimeBudget: null, endTime: null }] });
    // Zernio refuses either list when it asks for deleted objects.
    const statuses: (string | null)[] = [];
    vi.stubGlobal("fetch", async (url: URL) => (statuses.push(new URL(url).searchParams.get("status")), json({ data: [] })));
    await liveAdsets("k", "acc_1", "42");
    await liveCampaigns("k", "acc_1", "42");
    expect(statuses.map((s) => [s?.includes("ARCHIVED"), s?.includes("DELETED")])).toEqual([[true, false], [true, false]]);
    vi.stubGlobal("fetch", async () => json({ error: { code: "rate_limited", type: "x", message: "m" } }, 429));
    expect(await liveAdsets("k", "acc_1", "42")).toMatchObject({ ok: false, error: { kind: "rate_limited" } });
  });

  it("reads stored ads page by page with the time of each; cancelled means deleted, one not at Meta is left out, and the list never counts as complete", async () => {
    const item = { name: "Ad", status: "active", platformStatus: "ACTIVE", configuredStatus: "ACTIVE", platformAdId: "7", platformAdSetId: "1", platformCampaignId: "9", syncedAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-21T10:00:00Z" };
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      asked.push(new URL(url));
      return asked.length === 1
        ? json({ data: [item, { ...item, platformAdId: null }], pagination: { nextCursor: "n", hasMore: true } })
        : json({ data: [{ ...item, platformAdId: "8", status: "cancelled", syncedAt: null }, { ...item, platformAdId: "6", status: "cancelled", platformStatus: "ARCHIVED", configuredStatus: "ARCHIVED" }], pagination: { nextCursor: null, hasMore: false } });
    });
    const result = await storedAds("k", "acc_1", "42");
    expect(asked.map((u) => [u.searchParams.get("limit"), u.searchParams.get("cursor")])).toEqual([["100", null], ["100", "n"]]);
    expect(result.ok && result.value.complete).toBe(false);
    expect(result.ok && result.value.ads.map((a) => [a.id, a.ownStatus, a.effectiveStatus, a.readAt?.toISOString()])).toEqual([
      ["7", "active", "ACTIVE", "2026-12-20T10:00:00.000Z"],
      ["8", "deleted", "DELETED", "2026-12-21T10:00:00.000Z"],
      ["6", "archived", "ARCHIVED", "2026-12-20T10:00:00.000Z"],
    ]);
  });
});

describe("searchAdLibrary (feature 031)", () => {
  const request = { q: "ogród i dom", country: "PL", status: "active", media: "all", language: "", cursor: null } as const;
  const answer = (body: unknown) => {
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => (asked.push(url), json(body)));
    return asked;
  };
  const row = (id: string) => ({ id, page_id: "5" });

  it("asks by words or by Pages, with the cursor as a value, never as an address", async () => {
    const asked = answer({ data: [row("1")], pagination: { nextCursor: "https://evil.example/next", hasMore: true }, platform: "meta", meta: { total: null } });
    expect(await searchAdLibrary("key", request)).toMatchObject({ ok: true, value: { rows: [{ id: "1" }], cursor: "https://evil.example/next", cut: false } });
    await searchAdLibrary("key", { ...request, q: undefined, pageIds: ["1", "2"], status: "ended", media: "video", language: "pl", cursor: "https://evil.example/next" });
    expect(asked.map((url) => url.origin + url.pathname)).toEqual(Array(2).fill("https://api.zernio.com/v2/ad-library"));
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({ platform: "meta", includeMedia: "true", limit: "25", status: "ACTIVE", countries: "PL", q: "ogród i dom" });
    expect(Object.fromEntries(asked[1].searchParams)).toEqual({ platform: "meta", includeMedia: "true", limit: "25", status: "INACTIVE", countries: "PL", mediaType: "VIDEO", languages: "pl", pageIds: "1,2", cursor: "https://evil.example/next" });
  });

  it("says when part of a list is missing, and still shows the rest", async () => {
    for (const body of [{ data: [row("1"), { id: "x" }], pagination: { nextCursor: null, hasMore: false } }, { data: [row("1")], pagination: { nextCursor: null, hasMore: true } }, { data: [row("1")] }, { data: [row("1")], pagination: 5 }]) {
      answer(body);
      expect(await searchAdLibrary("key", request), JSON.stringify(body)).toMatchObject({ ok: true, value: { rows: [{ id: "1" }], cursor: null, cut: true } });
    }
    answer({ error: "?" });
    expect(await searchAdLibrary("key", request)).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
  });
});
