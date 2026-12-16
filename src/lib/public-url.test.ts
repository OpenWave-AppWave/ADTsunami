import { describe, expect, it } from "vitest";
import { zernioWebhookAddress } from "./public-url";

const at = (BETTER_AUTH_URL: string, extra: Record<string, string> = {}) => zernioWebhookAddress({ BETTER_AUTH_URL, ...extra });
const TEST_HOOK = { ADS_TEST_HOST: "fake-ads", META_GRAPH_URL: "http://fake-ads:3002/meta", ZERNIO_API_URL: "http://fake-ads:3002/zernio" };

describe("zernioWebhookAddress", () => {
  it("builds the address from the public URL, whatever its trailing slash or path", () => {
    expect(at("https://adtsunami.appwave.dev")).toEqual({ url: "https://adtsunami.appwave.dev/api/webhooks/zernio", reachable: true });
    expect(at("https://adtsunami.appwave.dev/").url).toBe("https://adtsunami.appwave.dev/api/webhooks/zernio");
    expect(at("https://adtsunami.appwave.dev/app/").url).toBe("https://adtsunami.appwave.dev/api/webhooks/zernio");
  });

  it("is unreachable for plain http, local names and private addresses", () => {
    for (const url of ["http://adtsunami.appwave.dev", "https://localhost:3001", "https://box.local", "https://intranet", "https://10.0.0.5", "https://192.168.1.2", "https://[::1]", "https://[fd00::1]", "https://127.0.0.1"]) {
      expect(at(url).reachable, url).toBe(false);
    }
  });

  it("is reachable on a public IP literal over https", () => {
    expect(at("https://51.38.113.169").reachable).toBe(true);
  });

  it("accepts http only with the fake ads server configured", () => {
    expect(at("http://localhost:3001").reachable).toBe(false);
    expect(at("http://localhost:3001", TEST_HOOK).reachable).toBe(true);
    expect(() => at("http://localhost:3001", { ADS_TEST_HOST: "fake-ads" })).toThrow();
  });
});
