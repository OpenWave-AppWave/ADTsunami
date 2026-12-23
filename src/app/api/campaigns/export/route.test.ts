import { expect, it, vi } from "vitest";

const total = vi.hoisted(() => ({ rows: 0 }));
vi.mock("@/lib/api-auth", () => ({ memberForRead: async () => ({ id: "m1" }), unauthorized: () => new Response(null, { status: 401 }) }));
vi.mock("@/lib/stats", async (original) => ({ ...(await original<object>()), statsScopes: async () => ({ accounts: [{ id: "77", timeZone: "Europe/Warsaw", currency: "PLN" }], currencies: [] }) }));
vi.mock("@/lib/ad-scores", () => ({ scoreRules: async () => ({}) }));
vi.mock("@/lib/ads-tree", async (original) => ({ ...(await original<object>()), adsTree: async () => ({ rows: [], total: total.rows }) }));

import { GET } from "./route";

it("refuses a view with more rows than a file holds instead of leaving some out", async () => {
  const get = () => GET(new Request("https://app.test/api/campaigns/export?account=77"));
  total.rows = 10_000;
  expect((await get()).status).toBe(200);
  total.rows = 10_001;
  const refused = await get();
  expect(refused.status).toBe(413);
  expect(await refused.text()).toContain("10001 rows");
});
