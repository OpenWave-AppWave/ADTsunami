import { expect, it, vi } from "vitest";

const given = vi.hoisted(() => ({ total: 0, rows: [] as object[], known: {}, asked: [] as unknown[] }));
vi.mock("@/lib/api-auth", () => ({ memberForRead: async () => ({ id: "m1" }), unauthorized: () => new Response(null, { status: 401 }) }));
vi.mock("@/lib/stats", async (original) => ({ ...(await original<object>()), statsScopes: async () => ({ accounts: [{ id: "77", timeZone: "Europe/Warsaw", currency: "PLN" }], currencies: [] }) }));
vi.mock("@/lib/ad-scores", () => ({ scoreRules: async () => ({}) }));
vi.mock("@/lib/period-figures", async (original) => ({
  ...(await original<object>()),
  readPeriod: async (...args: unknown[]) => (given.asked.push(args[3]), "slow"),
  knownPeriod: async () => given.known,
}));
vi.mock("@/lib/ads-tree", async (original) => ({ ...(await original<object>()), adsTree: async (...args: unknown[]) => (given.asked.push(args[4]), { rows: given.rows, total: given.total }) }));

import { GET } from "./route";

const get = () => GET(new Request("https://app.test/api/campaigns/export?account=77&level=ad"));

it("refuses a view with more rows than a file holds instead of leaving some out", async () => {
  given.total = 10_000;
  expect((await get()).status).toBe(200);
  given.total = 10_001;
  const refused = await get();
  expect(refused.status).toBe(413);
  expect(await refused.text()).toContain("10001 rows");
});

it("holds every new figure under its own name, and is complete without what Meta did not tell in time", async () => {
  Object.assign(given, { total: 1, asked: [], known: { ad: {} } });
  given.rows = [{ id: "1", name: "Zima", verdict: { lane: "watch" }, reach: null, frequency: 1.5, outboundClicks: 11, uniqueOutboundClicks: 9, uniqueOutboundCtr: 0.25, costPerUniqueOutboundClick: 4, purchases: 3, purchaseValue: 120.5, roasMeta: 2.5, revenue: 700, roasLeads: 7 }];
  const [head, line] = (await (await get()).text()).replace("\uFEFF", "").trim().split("\r\n").map((l) => l.split(",").map((c) => c.replaceAll('"', "")));
  const cells = Object.fromEntries(head.map((name, i) => [name, line[i]]));
  expect(line).toHaveLength(head.length);
  expect(cells).toMatchObject({ reach: "", frequency: "1.5", outbound_clicks: "11", unique_outbound_clicks: "9", unique_outbound_ctr: "0.25", cost_per_unique_outbound_click: "4", purchases: "3", purchase_value: "120.5", roas_meta: "2.5", revenue: "700", roas_leads: "7" });
  // The rows' level alone: a file has no line with totals.
  expect(given.asked).toEqual([["ad"], { ad: {} }]);
});
