import { expect, it } from "vitest";
import { peerSettings } from "./peer";

it("gives our https address, and test settings only away from one", () => {
  expect(peerSettings({ BETTER_AUTH_URL: "https://ads.example.com" })).toEqual({ testHosts: [], own: "https://ads.example.com" });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3001" })).toEqual({ testHosts: [], own: null });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3001", OCEAN_TEST_HOSTS: "fake-ads, hydrophone", OCEAN_TEST_BASE_URL: "http://web:3000" })).toEqual({ testHosts: ["fake-ads", "hydrophone"], own: "http://web:3000" });
  for (const env of [{ OCEAN_TEST_HOSTS: "x" }, { OCEAN_TEST_BASE_URL: "http://x" }]) expect(() => peerSettings({ BETTER_AUTH_URL: "https://ads.example.com", ...env })).toThrow();
});
