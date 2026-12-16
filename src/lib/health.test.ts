import { describe, expect, it, vi } from "vitest";
import { checkHealth } from "./health";

describe("checkHealth", () => {
  it("reports up when the database answers", async () => {
    await expect(checkHealth(async () => [{ "?column?": 1 }])).resolves.toEqual({ ok: true, db: "up" });
  });

  it("reports down instead of throwing when the database fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      checkHealth(async () => {
        throw new Error("ECONNREFUSED");
      }),
    ).resolves.toEqual({ ok: false, db: "down" });
  });
});
