import { afterEach, expect, it, vi } from "vitest";
import { oauthPlugins } from "./oauth";

afterEach(() => vi.unstubAllEnvs());

// The library refuses such an address when it is made, which would end the whole app, signing in included.
it.each([["https://ads.example.com", true], ["http://localhost:3001", true], ["http://127.0.0.1:3001", true], ["http://192.168.1.20:3000", false], ["http://ads.lan", false]])("at %s assistants can sign in: %s", (url, possible) => {
  vi.stubEnv("BETTER_AUTH_URL", url);
  expect(oauthPlugins().length > 0).toBe(possible);
});
