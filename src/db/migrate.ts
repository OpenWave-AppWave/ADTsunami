import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const db = drizzle({ connection: { connectionString, connectionTimeoutMillis: 10_000 } });
try {
  // The old worker still runs: Postgres may end a migration that deadlocks with it (40P01). Each run is one transaction,
  // so nothing of it stays and it can simply run again.
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate(db, { migrationsFolder: process.env.MIGRATIONS_DIR ?? "drizzle" });
      break;
    } catch (error) {
      const { code, cause } = error as { code?: string; cause?: { code?: string } };
      if ((code ?? cause?.code) !== "40P01" || attempt === 5) throw error;
      console.warn("a migration deadlocked with another connection; running it again");
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  console.log("migrations applied");
} finally {
  await db.$client.end();
}
