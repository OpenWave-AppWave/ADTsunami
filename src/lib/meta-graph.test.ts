import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HttpResult } from "./ads-http";
import { ads, adsets, appsecretProof, campaignDays, campaigns, classifyGraphError, debugToken, formLeads, insightsReach, listAdAccounts, rateLimitWait, readAd, splitRange, usagePressure } from "./meta-graph";

afterEach(() => vi.unstubAllGlobals());

const credentials = { appId: "123456", appSecret: "0123456789abcdef0123456789abcdef", token: "EAAB-token-value-123" };
const graphError = (code: number, subcode?: number, status = 400, headers: Record<string, string> = {}): HttpResult => ({
  ok: true,
  status,
  body: { error: { message: "x", type: "OAuthException", code, ...(subcode && { error_subcode: subcode }) } },
  headers: new Headers(headers),
});
const json = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers });
const row = (campaign: string, day: string, spend = "1.50") => ({ campaign_id: campaign, campaign_name: `C${campaign}`, ad_id: `${campaign}1`, ad_name: `A${campaign}`, spend, impressions: "100", clicks: "4", date_start: day, date_stop: day });

describe("appsecretProof", () => {
  it("is the hex HMAC-SHA256 of the token keyed by the app secret", () => {
    expect(appsecretProof("tok", "sec")).toBe(createHmac("sha256", "sec").update("tok").digest("hex"));
  });
});

describe("classifyGraphError", () => {
  it("separates connection auth, account access, limits, outages and refusals", () => {
    expect(classifyGraphError(graphError(190, 463), true)).toEqual({ kind: "auth", scope: "connection", code: "meta_190" });
    expect(classifyGraphError(graphError(200), true)).toEqual({ kind: "auth", scope: "account", code: "meta_200" });
    expect(classifyGraphError(graphError(200), false)).toEqual({ kind: "auth", scope: "connection", code: "meta_200" });
    expect(classifyGraphError(graphError(100, 33), true)).toEqual({ kind: "auth", scope: "account", code: "meta_100" });
    expect(classifyGraphError(graphError(80000), true).kind).toBe("rate_limited");
    expect(classifyGraphError(graphError(2, undefined, 500), true).kind).toBe("transient");
    expect(classifyGraphError({ ok: false, error: "timeout" }, true)).toEqual({ kind: "transient", code: "timeout" });
    expect(classifyGraphError(graphError(100, 1487534), true)).toEqual({ kind: "invalid", code: "meta_100_1487534" });
  });
});

describe("rate limit headers", () => {
  it("waits as long as the larger hint says, at least 5 minutes", () => {
    const headers = new Headers({
      "x-business-use-case-usage": JSON.stringify({ "987": [{ type: "ads_insights", call_count: 100, estimated_time_to_regain_access: 30 }] }),
      "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 100, reset_time_duration: 120 }),
    });
    expect(rateLimitWait(headers, 0).getTime()).toBe(30 * 60_000);
    expect(rateLimitWait(new Headers({ "x-ad-account-usage": "not json" }), 0).getTime()).toBe(5 * 60_000);
  });

  it("reports pressure at 75 % for the app (connection) or the account", () => {
    expect(usagePressure(new Headers({ "x-app-usage": JSON.stringify({ call_count: 80 }) }))).toBe("connection");
    expect(usagePressure(new Headers({ "x-fb-ads-insights-throttle": JSON.stringify({ app_id_util_pct: 76, acc_id_util_pct: 1 }) }))).toBe("connection");
    expect(usagePressure(new Headers({ "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 90 }) }))).toBe("account");
    expect(usagePressure(new Headers({ "x-app-usage": JSON.stringify({ call_count: 10 }) }))).toBeNull();
  });
});

describe("debugToken", () => {
  it("asks with the app token in the header and reads app, validity, scopes and expiry", async () => {
    const fetch = vi.fn(async () => json({ data: { app_id: "123456", is_valid: true, expires_at: 1_800_000_000, scopes: ["ads_read", "ads_management"] } }));
    vi.stubGlobal("fetch", fetch);
    const result = await debugToken(credentials);
    expect(result).toEqual({ ok: true, value: { appId: "123456", valid: true, scopes: ["ads_read", "ads_management"], expiresAt: new Date(1_800_000_000_000) } });
    const [, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
    expect(init.headers).toMatchObject({ Authorization: `Bearer 123456|${credentials.appSecret}` });
  });
});

describe("listAdAccounts", () => {
  it("follows cursors against the fixed host, never Meta's next URL", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(url.toString());
      return urls.length === 1
        ? json({ data: [{ account_id: "1", name: "A", account_status: 1, currency: "EUR", timezone_name: "Europe/Warsaw", amount_spent: "1234" }], paging: { cursors: { after: "c1" }, next: "https://evil.example/next?access_token=x" } })
        : json({ data: [{ account_id: "2", name: "B", account_status: 2, disable_reason: 3, currency: "JPY", timezone_name: "Asia/Tokyo" }], paging: { cursors: { after: "c2" } } });
    });
    const result = await listAdAccounts(credentials);
    expect(result.ok && result.value.map((a) => [a.id, a.status, a.amountSpentMinor])).toEqual([["1", 1, BigInt(1234)], ["2", 2, null]]);
    expect(urls[1]).toMatch(/^https:\/\/graph\.facebook\.com\/v27\.0\/me\/adaccounts\?.*after=c1/);
    expect(urls.join()).not.toContain("evil");
  });

  it("refuses a page that does not have the documented shape", async () => {
    vi.stubGlobal("fetch", async () => json({ data: [{ account_id: "1; drop", name: "A" }] }));
    expect(await listAdAccounts(credentials)).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
  });
});

describe("campaignDays", () => {
  it("collects every page and reports usage pressure", async () => {
    let call = 0;
    vi.stubGlobal("fetch", async () =>
      ++call === 1
        ? json({ data: [row("11", "2026-12-01")], paging: { cursors: { after: "a" }, next: "x" } }, { "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 80 }) })
        : json({ data: [row("11", "2026-12-02")] }),
    );
    const result = await campaignDays(credentials, "42", "2026-12-01", "2026-12-02");
    expect(result.ok && result.value.rows.map((r) => r.day)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(result.ok && result.value.pressure).toBe("account");
  });

  it("splits the range when Meta says there is too much data", async () => {
    const ranges: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      const range = url.searchParams.get("time_range") ?? "";
      ranges.push(range);
      return range.includes('"since":"2026-11-17","until":"2026-12-16"')
        ? new Response(JSON.stringify({ error: { code: 100, error_subcode: 1487534 } }), { status: 400 })
        : json({ data: [row("11", JSON.parse(range).since)] });
    });
    const result = await campaignDays(credentials, "42", "2026-11-17", "2026-12-16");
    expect(ranges).toHaveLength(4);
    expect(result.ok && result.value.rows).toHaveLength(3);
  });

  it("splits the range when it has more pages than are read of one", async () => {
    const ranges: { since: string; until: string }[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      const range = JSON.parse(url.searchParams.get("time_range") ?? "");
      ranges.push(range);
      return json({ data: [row("11", range.since)], ...(range.since === "2026-11-17" && range.until === "2026-12-16" && { paging: { cursors: { after: "a" }, next: "x" } }) });
    });
    const result = await campaignDays(credentials, "42", "2026-11-17", "2026-12-16");
    // Nothing of the range that was given up is kept: its rows come again with the parts.
    expect(result.ok && result.value.rows.map((r) => r.day)).toEqual(["2026-11-17", "2026-11-27", "2026-12-07"]);
    expect(ranges).toHaveLength(103);
    // Known to be too long: nothing is read for nothing.
    ranges.length = 0;
    const again = await campaignDays(credentials, "42", "2026-11-17", "2026-12-16", { many: true });
    expect(again.ok && again.value.rows).toHaveLength(3);
    expect(ranges).toHaveLength(3);
  });

  it("returns the error, not part of the window, when a later page fails", async () => {
    let call = 0;
    vi.stubGlobal("fetch", async () =>
      ++call === 1 ? json({ data: [row("11", "2026-12-01")], paging: { cursors: { after: "a" }, next: "x" } }) : new Response(JSON.stringify({ error: { code: 190, error_subcode: 460 } }), { status: 400 }),
    );
    expect(await campaignDays(credentials, "42", "2026-12-01", "2026-12-02")).toEqual({ ok: false, error: { kind: "auth", scope: "connection", code: "meta_190" } });
  });
});

describe("insightsReach", () => {
  it("asks once for a whole level, deleted ads too, with everything a period does not add up to", async () => {
    const urls: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(url);
      return json({ data: [{ campaign_id: "9", reach: "10", impressions: "25", spend: "3.00", unique_outbound_clicks: [{ action_type: "outbound_click", value: "2" }] }] });
    });
    const figures = { reach: 10, impressions: 25, spend: 3, uniqueOutboundClicks: 2 };
    expect(await insightsReach(credentials, "77", "campaign", "2026-12-01", "2026-12-07")).toEqual({ ok: true, value: { objects: { "9": figures }, pressure: null } });
    expect(await insightsReach(credentials, "77", "account", "2026-12-01", "2026-12-07")).toEqual({ ok: true, value: { objects: { "77": figures }, pressure: null } });
    expect(urls.map((u) => [u.searchParams.get("level"), u.searchParams.get("fields")])).toEqual([
      ["campaign", "campaign_id,reach,impressions,spend,unique_outbound_clicks"],
      ["account", "reach,impressions,spend,unique_outbound_clicks"],
    ]);
    expect(urls[0].searchParams.has("time_increment")).toBe(false);
    expect(urls[0].searchParams.get("filtering")).toContain("DELETED");
  });
});

describe("splitRange", () => {
  it("covers the range in three parts without gaps", () => {
    expect(splitRange("2026-11-17", "2026-12-16")).toEqual([
      ["2026-11-17", "2026-11-26"],
      ["2026-11-27", "2026-12-06"],
      ["2026-12-07", "2026-12-16"],
    ]);
    expect(splitRange("2026-12-01", "2026-12-01")).toEqual([["2026-12-01", "2026-12-01"]]);
  });
});

describe("leads (feature 004)", () => {
  it("reads a form's leads with the Page token and a proof made with that token, skipping malformed leads", async () => {
    const calls: [URL, RequestInit][] = [];
    vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
      calls.push([url, init]);
      return json({ data: [{ id: "111", created_time: "2026-12-16T10:00:00+0000", ad_id: "5", field_data: [{ name: "email", values: ["a@b.c"] }] }, { id: "bad" }] });
    });
    const result = await formLeads(credentials.appSecret, "PAGE-token-1234567890", "777", { since: 1_700_000_000 });
    expect(result.ok && result.value.leads.map((l) => l.id)).toEqual(["111"]);
    // The other one came in a shape we do not know: said, not swallowed.
    expect(result.ok && result.value.skipped).toBe(1);
    const [url, init] = calls[0];
    expect(url.pathname).toMatch(/\/777\/leads$/);
    expect(url.searchParams.get("appsecret_proof")).toBe(appsecretProof("PAGE-token-1234567890", credentials.appSecret));
    expect(JSON.parse(url.searchParams.get("filtering") ?? "")).toEqual([{ field: "time_created", operator: "GREATER_THAN", value: 1_700_000_000 }]);
    expect(init.headers).toMatchObject({ Authorization: "Bearer PAGE-token-1234567890" });
  });

  it("past the page limit answers what it read and says there is more, up to `until`", async () => {
    const urls: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      urls.push(url);
      return json({ data: [{ id: String(urls.length), created_time: "2026-12-16T10:00:00+0000" }], paging: { cursors: { after: "c" }, next: "https://x" } });
    });
    const result = await formLeads(credentials.appSecret, "PAGE-token-1234567890", "777", { since: 100, until: 200 });
    expect(result.ok && [result.value.leads.length, result.value.more]).toEqual([20, true]);
    expect(JSON.parse(urls[0].searchParams.get("filtering") ?? "")).toEqual([
      { field: "time_created", operator: "GREATER_THAN", value: 100 },
      { field: "time_created", operator: "LESS_THAN", value: 201 },
    ]);
  });

  it("reads an ad's account, names and creative image", async () => {
    vi.stubGlobal("fetch", async () =>
      json({ id: "5", name: "Ad", account_id: "42", adset_id: "6", campaign_id: "7", adset: { name: "Set" }, campaign: { name: "Camp" }, creative: { id: "8", thumbnail_url: "https://scontent.fbcdn.net/t.jpg" } }),
    );
    expect(await readAd(credentials, "5")).toEqual({
      ok: true,
      value: { id: "5", adAccountId: "42", name: "Ad", adsetId: "6", adsetName: "Set", campaignId: "7", campaignName: "Camp", creativeId: "8", thumbnailUrl: "https://scontent.fbcdn.net/t.jpg" },
    });
  });
});

describe("an answer with more than was asked for", () => {
  // Never a shortened list: autopilot counts an account's budgets with it.
  it("is refused whole, and so is a list that never ends", async () => {
    const item = { id: "1", name: "x", effective_status: "ACTIVE", daily_budget: "100" };
    vi.stubGlobal("fetch", async () => json({ data: Array(501).fill(item) }));
    expect(await campaigns(credentials, "42", "PLN")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
    vi.stubGlobal("fetch", async () => json({ data: [item], paging: { cursors: { after: "c" }, next: "https://x" } }));
    expect(await campaigns(credentials, "42", "PLN")).toEqual({ ok: false, error: { kind: "invalid", code: "too_many_pages" } });
    expect(await listAdAccounts(credentials, { deadline: Date.now() - 1 })).toEqual({ ok: false, error: { kind: "transient", code: "deadline" } });
  });
});

describe("an answer that announces more without the way to it", () => {
  it("is refused, so that no list looks whole; leads read so far are kept, with more to come", async () => {
    vi.stubGlobal("fetch", async () => json({ data: [], paging: { next: "https://graph.facebook.com/x" } }));
    const broken = { ok: false, error: { kind: "invalid", code: "invalid_response" } };
    expect(await campaigns(credentials, "42", "PLN")).toEqual(broken);
    expect(await adsets(credentials, "42", "PLN")).toEqual(broken);
    expect(await ads(credentials, "42")).toEqual(broken);
    expect(await formLeads("s".repeat(32), "page", "3001", { since: 100 })).toEqual({ ok: true, value: { leads: [], more: true } });
  });
});

describe("campaigns", () => {
  it("reads each campaign's own budget in major units of the account currency; 0 means none", async () => {
    vi.stubGlobal("fetch", async () =>
      json({
        data: [
          { id: "1", name: "Lifetime", effective_status: "ACTIVE", daily_budget: "0", lifetime_budget: "100000", budget_remaining: "2050" },
          { id: "2", name: "Daily", effective_status: "PAUSED", daily_budget: "15000", lifetime_budget: "0", budget_remaining: "0" },
          { id: "3", name: "Ad set budgets", effective_status: "ACTIVE" },
        ],
      }),
    );
    const result = await campaigns(credentials, "1001", "PLN");
    expect(result.ok && result.value.map((c) => [c.id, c.dailyBudget, c.lifetimeBudget, c.budgetRemaining])).toEqual([
      ["1", null, "1000.00", "20.50"],
      ["2", "150.00", null, null],
      ["3", null, null, null],
    ]);
    vi.stubGlobal("fetch", async () => json({ data: [{ id: "1", name: "Yen", lifetime_budget: "50000", budget_remaining: "1200" }] }));
    const yen = await campaigns(credentials, "1002", "JPY");
    expect(yen.ok && [yen.value[0].lifetimeBudget, yen.value[0].budgetRemaining]).toEqual(["50000", "1200"]);
  });
});

describe("adsets and ads (feature 022)", () => {
  it("reads every page with the own switch, Meta's word and the budget; asks for archived ones, not for deleted ones", async () => {
    const asked: URL[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      asked.push(new URL(url));
      return asked.length === 1
        ? json({ data: [{ id: "1", name: "Pol\u0000ska", campaign_id: "9", status: "ACTIVE", effective_status: "campaign_paused", daily_budget: "5000", lifetime_budget: "0", end_time: "2026-12-31T23:59:00+0100" }], paging: { cursors: { after: "c" }, next: "https://x" } })
        : json({ data: [{ id: "2", name: "Niemcy", campaign_id: "9", status: "ARCHIVED", effective_status: "ARCHIVED", end_time: "1970-01-01T00:00:00+0000" }] });
    });
    expect(await adsets(credentials, "42", "PLN")).toEqual({
      ok: true,
      value: [
        { id: "1", name: "Polska", campaignId: "9", ownStatus: "active", effectiveStatus: "CAMPAIGN_PAUSED", dailyBudget: "50.00", lifetimeBudget: null, endTime: new Date("2026-12-31T22:59:00Z") },
        { id: "2", name: "Niemcy", campaignId: "9", ownStatus: "archived", effectiveStatus: "ARCHIVED", dailyBudget: null, lifetimeBudget: null, endTime: null },
      ],
    });
    expect(asked[1].searchParams.get("after")).toBe("c");
    const statuses = JSON.parse(asked[0].searchParams.get("effective_status") as string);
    expect([statuses.includes("ARCHIVED"), statuses.includes("DELETED")]).toEqual([true, false]);
  });

  it("lists ads completely or not at all", async () => {
    const item = { id: "7", name: "Ad", adset_id: "1", campaign_id: "9", status: "PAUSED", effective_status: "PAUSED" };
    vi.stubGlobal("fetch", async () => json({ data: [item] }));
    expect(await ads(credentials, "42")).toEqual({ ok: true, value: { complete: true, ads: [{ id: "7", name: "Ad", adsetId: "1", campaignId: "9", ownStatus: "paused", effectiveStatus: "PAUSED", readAt: null }] } });
    vi.stubGlobal("fetch", async () => json({ data: [item, { ...item, id: "7/x" }] }));
    expect(await ads(credentials, "42")).toEqual({ ok: false, error: { kind: "invalid", code: "invalid_response" } });
    vi.stubGlobal("fetch", async () => json({ data: [item], paging: { cursors: { after: "c" }, next: "https://x" } }));
    expect(await ads(credentials, "42")).toEqual({ ok: false, error: { kind: "invalid", code: "too_many_pages" } });
  });
});
