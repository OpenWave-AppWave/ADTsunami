import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not set");

const db = drizzle({ connection: { connectionString, connectionTimeoutMillis: 10_000 } });
try {
  await migrate(db, { migrationsFolder: process.env.MIGRATIONS_DIR ?? "drizzle" });
  console.log("migrations applied");
} finally {
  await db.$client.end();
}
