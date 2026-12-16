import { afterEach, describe, expect, it, vi } from "vitest";
import { validateNewPassword } from "./passwords";

const clean = async () => false;

describe("validateNewPassword", () => {
  afterEach(() => vi.useRealTimers());

  it("enforces 12 to 128 characters before asking the breach service", async () => {
    const check = vi.fn(clean);
    expect(await validateNewPassword("a".repeat(11), check)).toBe("password_too_short");
    expect(await validateNewPassword("a".repeat(129), check)).toBe("password_too_long");
    expect(check).not.toHaveBeenCalled();
    expect(await validateNewPassword("a".repeat(12), check)).toBeNull();
  });

  it("rejects breached passwords", async () => {
    expect(await validateNewPassword("correct horse battery", async () => true)).toBe("password_compromised");
  });

  it("accepts on length when the breach service fails or hangs", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await validateNewPassword("long enough password", async () => Promise.reject(new Error("503")))).toBeNull();
    vi.useFakeTimers();
    const pending = validateNewPassword("long enough password", () => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pending).toBeNull();
  });
});
