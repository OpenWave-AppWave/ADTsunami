import { defineConfig } from "vitest/config";

// `pnpm test` runs pure unit tests; `pnpm test:db` runs the data-layer tests against the compose Postgres.
const db = process.env.VITEST_DB === "1";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: db
    ? { include: ["src/**/*.db.test.ts"], setupFiles: ["src/test/load-env.ts"], fileParallelism: false, testTimeout: 30_000 }
    : { include: ["src/**/*.test.ts"], exclude: ["src/**/*.db.test.ts"] },
});
