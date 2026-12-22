import { expect, it, vi } from "vitest";
import { peerSettings } from "./peer";

it("gives our https address, and test settings only away from one", () => {
  expect(peerSettings({ BETTER_AUTH_URL: "https://ads.example.com" })).toEqual({ testHosts: [], own: "https://ads.example.com" });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3001" })).toEqual({ testHosts: [], own: null });
  expect(peerSettings({ BETTER_AUTH_URL: "http://localhost:3001", OCEAN_TEST_HOSTS: "fake-ads, hydrophone", OCEAN_TEST_BASE_URL: "http://web:3000" })).toEqual({ testHosts: ["fake-ads", "hydrophone"], own: "http://web:3000" });
  for (const env of [{ OCEAN_TEST_HOSTS: "x" }, { OCEAN_TEST_BASE_URL: "http://x" }]) expect(() => peerSettings({ BETTER_AUTH_URL: "https://ads.example.com", ...env })).toThrow();
  expect(() => peerSettings({ BETTER_AUTH_URL: " https://ads.example.com", OCEAN_TEST_HOSTS: "x" })).toThrow();
});

it("ends the server that has test settings at a public address", async () => {
  const exit = vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  vi.stubEnv("BETTER_AUTH_URL", "https://ads.example.com");
  vi.stubEnv("OCEAN_TEST_HOSTS", "x");
  vi.resetModules();
  await expect(import("./peer")).rejects.toThrow("exit");
  expect(exit).toHaveBeenCalledWith(1);
  vi.unstubAllEnvs();
  exit.mockRestore();
});
