import type { lookup } from "node:dns/promises";
import { afterEach, describe, expect, it } from "vitest";
import { assertMailPort, isBlockedAddress, resolvePublicHost, usesImplicitTls } from "./net-guard";

const resolver = (addresses: string[]) => (async () => addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))) as unknown as typeof lookup;

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1", "10.0.1.5", "172.17.0.2", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "::ffff:10.0.0.1", "::ffff:7f00:1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "::ffff:0:10.0.0.1", "2002:a00:1::1", "not-an-ip",
  ])("blocks %s", (address) => expect(isBlockedAddress(address)).toBe(true));

  it.each(["142.250.74.109", "51.38.113.169", "2a00:1450:4001:82b::206d"])("allows public %s", (address) =>
    expect(isBlockedAddress(address)).toBe(false),
  );
});

describe("resolvePublicHost", () => {
  afterEach(() => {
    delete process.env.INSECURE_MAIL_TEST_HOSTS;
  });

  it("returns the vetted address to connect to", async () => {
    await expect(resolvePublicHost("smtp.gmail.com", resolver(["142.250.74.109"]))).resolves.toBe("142.250.74.109");
  });

  it("refuses a host if any of its addresses is internal (rebinding via mixed answers)", async () => {
    await expect(resolvePublicHost("evil.example", resolver(["142.250.74.109", "10.0.0.5"]))).rejects.toMatchObject({ code: "address_not_allowed" });
  });

  it("refuses internal IP literals and reports unknown hosts", async () => {
    await expect(resolvePublicHost("169.254.169.254")).rejects.toMatchObject({ code: "address_not_allowed" });
    const failing = (async () => Promise.reject(new Error("ENOTFOUND"))) as unknown as typeof lookup;
    await expect(resolvePublicHost("nope.invalid", failing)).rejects.toMatchObject({ code: "host_not_found" });
  });

  it("lets only the configured test host through", async () => {
    process.env.INSECURE_MAIL_TEST_HOSTS = "greenmail";
    await expect(resolvePublicHost("greenmail", resolver(["172.18.0.3"]))).resolves.toBe("greenmail");
    await expect(resolvePublicHost("db", resolver(["172.18.0.2"]))).rejects.toMatchObject({ code: "address_not_allowed" });
  });
});

describe("mail ports", () => {
  it("allows only submission and IMAP ports with TLS", () => {
    expect(() => assertMailPort("smtp", "smtp.example.com", 25)).toThrow("port_not_allowed");
    expect(() => assertMailPort("imap", "imap.example.com", 5432)).toThrow("port_not_allowed");
    expect(() => assertMailPort("smtp", "smtp.example.com", 587)).not.toThrow();
    expect(usesImplicitTls("smtp", 465)).toBe(true);
    expect(usesImplicitTls("smtp", 587)).toBe(false);
    expect(usesImplicitTls("imap", 143)).toBe(false);
  });
});
