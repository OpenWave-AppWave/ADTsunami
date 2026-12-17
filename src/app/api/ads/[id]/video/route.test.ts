import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { member, videoUrlFor } = vi.hoisted(() => ({ member: { id: "member-a" }, videoUrlFor: vi.fn(async () => "https://video.xx.fbcdn.net/v.mp4") }));
vi.mock("@/lib/api-auth", () => ({ memberForRead: async () => member, unauthorized: () => new Response(null, { status: 401 }) }));
vi.mock("@/lib/db", () => ({ withoutQueryValues: <T>(work: Promise<T>) => work }));
vi.mock("@/lib/ad-previews", () => ({ videoUrlFor }));
vi.mock("@/lib/ads-http", () => ({ openVideo: async () => ({ status: 206, headers: { "content-range": "bytes 0-1/2" }, body: null }) }));

const get = () => GET(new Request("http://localhost/api/ads/11/video", { headers: { range: "bytes=0-" } }), { params: Promise.resolve({ id: "11" }) });

describe("GET /api/ads/[id]/video", () => {
  beforeEach(() => videoUrlFor.mockClear());

  it("streams up to 120 requests a minute per member, then answers 429 without reading Meta or Zernio", async () => {
    for (let i = 0; i < 120; i++) expect((await get()).status).toBe(206);
    const limited = await get();
    expect(limited.status).toBe(429);
    expect(videoUrlFor).toHaveBeenCalledTimes(120);
    member.id = "member-b";
    expect((await get()).status).toBe(206);
  });
});
