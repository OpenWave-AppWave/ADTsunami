import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

const { startUpload } = vi.hoisted(() => ({ startUpload: vi.fn(async () => ({ ok: true, id: "r", chunkBytes: 1 })) }));
vi.mock("@/lib/api-auth", () => ({ memberForRequest: async () => ({ id: "member-a" }), unauthorized: () => new Response(null, { status: 401 }) }));
vi.mock("@/lib/db", () => ({ withoutQueryValues: <T>(work: Promise<T>) => work }));
vi.mock("@/lib/recordings", () => ({ startUpload }));

/** A body sent in chunks without Content-Length, as a client may stream it. */
const streamed = (text: string) =>
  new Request("http://localhost/api/uploads/recordings?lead=x", {
    method: "POST",
    body: new Blob([text]).stream(),
    duplex: "half",
  } as RequestInit);

describe("POST /api/uploads/recordings", () => {
  beforeEach(() => startUpload.mockClear());

  it("reads at most 4 kB of JSON, also without Content-Length, before opening an upload", async () => {
    const small = JSON.stringify({ name: "a.ogg", size: 10, type: "audio/ogg" });
    expect((await POST(streamed(small))).status).toBe(200);
    expect(startUpload).toHaveBeenCalledWith({ leadId: "x", memberId: "member-a", fileName: "a.ogg", size: 10, type: "audio/ogg" });
    const big = JSON.stringify({ name: "a".repeat(5000), size: 10, type: "audio/ogg" });
    expect((await POST(streamed(big))).status).toBe(400);
    expect((await POST(streamed("not json"))).status).toBe(400);
    expect(startUpload).toHaveBeenCalledTimes(1);
  });
});
