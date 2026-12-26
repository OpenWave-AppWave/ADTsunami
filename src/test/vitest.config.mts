import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

// `pnpm test` runs pure unit tests; `pnpm test:db` runs the data-layer tests on the compose Postgres, each
// file in a database of its own.
const db = process.env.VITEST_DB === "1";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: db
    ? { include: ["src/**/*.db.test.ts"], globalSetup: ["src/test/own-database.ts"], setupFiles: ["src/test/file-database.ts"], maxWorkers: Math.min(6, availableParallelism()), testTimeout: 30_000 }
    : { include: ["src/**/*.test.ts"], exclude: ["src/**/*.db.test.ts"] },
});
