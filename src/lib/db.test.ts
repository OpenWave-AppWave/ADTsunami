import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { withoutQueryValues } from "./db";

describe("withoutQueryValues", () => {
  it("drops bound values from query errors and keeps the Postgres code", async () => {
    const failed = new DrizzleQueryError("insert into contact values ($1)", ["ola@firma.pl"], Object.assign(new Error("boom"), { code: "22021" }));
    const error = await withoutQueryValues(Promise.reject(failed)).catch((e: unknown) => e as Error);
    expect(error.message).toBe("database query failed (22021)");
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain("ola@firma.pl");
  });

  it("passes other errors and results through", async () => {
    const other = new Error("NEXT_REDIRECT");
    await expect(withoutQueryValues(Promise.reject(other))).rejects.toBe(other);
    await expect(withoutQueryValues(Promise.resolve(1))).resolves.toBe(1);
  });
});
