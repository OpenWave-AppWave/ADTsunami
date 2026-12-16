import { describe, expect, it } from "vitest";
import { mapConnectionError, testSmtp, withDeadline } from "./mail-connection";
import { GuardError } from "./net-guard";

describe("mapConnectionError", () => {
  it.each([
    [{ code: "EAUTH", responseCode: 535 }, "wrong_password"],
    [{ authenticationFailed: true, response: "NO [AUTHENTICATIONFAILED]" }, "wrong_password"],
    [{ code: "EDNS" }, "host_not_found"],
    [{ code: "ESOCKET", originalCode: "ECONNREFUSED" }, "connection_refused"],
    [{ code: "CONNECT_TIMEOUT" }, "timeout"],
    [{ code: "ETIMEDOUT" }, "timeout"],
    [{ code: "ETLS" }, "tls_error"],
    [{ code: "DEPTH_ZERO_SELF_SIGNED_CERT" }, "tls_error"],
    [{ code: "ERR_TLS_CERT_ALTNAME_INVALID" }, "tls_error"],
    [new GuardError("address_not_allowed"), "address_not_allowed"],
    [new Error("boom"), "connection_failed"],
  ])("%o → %s", (error, code) => expect(mapConnectionError(error)).toBe(code));
});

describe("testSmtp", () => {
  it("refuses internal targets before opening a socket", async () => {
    expect(await testSmtp({ host: "127.0.0.1", port: 465 }, { username: "u", password: "p" })).toBe("address_not_allowed");
    expect(await testSmtp({ host: "smtp.gmail.com", port: 25 }, { username: "u", password: "p" })).toBe("port_not_allowed");
  });
});

describe("withDeadline", () => {
  it("aborts work that outlives the deadline and reports a timeout, even when aborting fails the work", async () => {
    // Like SMTPConnection.close(): aborting makes the work reject at once with a generic error.
    const { promise: stalled, reject } = Promise.withResolvers<never>();
    const error = await withDeadline(stalled, 10, () => reject(Object.assign(new Error("closed"), { code: "ECONNECTION" }))).catch((e: unknown) => e);
    expect(mapConnectionError(error)).toBe("timeout");
  });

  it("passes results through before the deadline", async () => {
    await expect(withDeadline(Promise.resolve("ok"), 1_000, () => {})).resolves.toBe("ok");
  });
});
