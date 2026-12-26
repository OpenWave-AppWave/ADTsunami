import { describe, expect, it, vi } from "vitest";
import { checkHealth } from "./health";

describe("checkHealth", () => {
  it("says whether the worker is there, and stays ok without it", async () => {
    await expect(checkHealth(async () => ({ up: true, at: new Date() }))).resolves.toEqual({ ok: true, db: "up", worker: "up" });
    await expect(checkHealth(async () => ({ up: false, at: null }))).resolves.toEqual({ ok: true, db: "up", worker: "down" });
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
