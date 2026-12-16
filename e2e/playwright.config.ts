import { defineConfig } from "@playwright/test";

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  outputDir: "./results",
  use: { baseURL: process.env.BASE_URL ?? "http://localhost:3001" },
});
