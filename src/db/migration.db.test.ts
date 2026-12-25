import { readdirSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

// Feature 026. The web container migrates while the old worker still runs. On a database of its own, as it was before.
const name = `adtsunami_migration_${process.pid}`;
const statements = (file: string) => readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint");
const files = readdirSync("drizzle").filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
const connect = async (database?: string) => {
  const url = new URL(process.env.DATABASE_URL as string);
  if (database) url.pathname = `/${database}`;
  const client = new Client({ connectionString: url.href });
  await client.connect();
  return client;
};
let admin: Client;

beforeAll(async () => {
  admin = await connect();
  await admin.query(`create database ${name}`);
}, 60_000);
afterAll(async () => {
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
});

it("0048 waits for a sync that is writing instead of deadlocking with it", async () => {
  const [migration, sync, watch] = await Promise.all([connect(name), connect(name), connect(name)]);
  try {
    for (const file of files.filter((f) => f < "0048")) for (const statement of statements(file)) await migration.query(statement);
    await migration.query("insert into ad_account (id, name, status, currency, time_zone) values ('1', 'Konto', 1, 'PLN', 'Europe/Warsaw')");
    // `syncAccount`: the account first, its days later, in one transaction.
    await sync.query("begin; update ad_account set last_synced_at = now() where id = '1'");
    await migration.query("begin");
    const migrated = (async () => {
      for (const statement of statements(files.find((f) => f.startsWith("0048")) as string)) await migration.query(statement);
      await migration.query("commit");
    })();
    const failed = migrated.then(() => null, (error: Error) => error.message);
    await expect.poll(async () => (await watch.query("select 1 from pg_locks where not granted")).rowCount, { timeout: 10_000 }).toBeGreaterThan(0);
    await sync.query("delete from ad_day where ad_account_id = '1'");
    await sync.query("commit");
    expect(await failed).toBeNull();
    expect((await watch.query("select purchases from ad_day")).rowCount).toBe(0);
  } finally {
    await Promise.allSettled([migration.end(), sync.end(), watch.end()]);
  }
}, 60_000);
