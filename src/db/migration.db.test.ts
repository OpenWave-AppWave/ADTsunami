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

it("0048 waits for a sync that is writing instead of deadlocking with it, and knows how far back days were read", async () => {
  const [migration, sync, watch] = await Promise.all([connect(name), connect(name), connect(name)]);
  try {
    for (const file of files.filter((f) => f < "0048")) for (const statement of statements(file)) await migration.query(statement);
    await migration.query("insert into ad_account (id, name, status, currency, time_zone, last_synced_at) select id, 'Konto', 1, 'PLN', 'Europe/Warsaw', case when id <> '4' then timestamp '2026-12-20 12:00' end from unnest(array['1', '2', '3', '4']) id");
    // Rows of every day since 1 October; the same without 5 November, and only since 1 December.
    await migration.query(`insert into ad_day (ad_id, day, ad_account_id, campaign_id, spend, impressions, clicks)
      select 'a' || a, d, a, 'c', 1, 1, 1 from (values ('1', date '2026-10-01'), ('2', '2026-10-01'), ('3', '2026-12-01')) v(a, first), generate_series(first, date '2026-12-20', '1 day') d where not (a = '2' and d = '2026-11-05')`);
    // `syncAccount`: the account first, its days later, in one transaction.
    await sync.query("begin; update ad_account set last_synced_at = now() where id = '1'");
    await migration.query("begin");
    const migrated = (async () => {
      for (const statement of statements(files.find((f) => f.startsWith("0048")) as string)) await migration.query(statement);
      await migration.query("commit");
    })();
    const failed = migrated.then(() => null, (error: Error) => error.message);
    await expect.poll(async () => (await watch.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount, { timeout: 10_000 }).toBeGreaterThan(0);
    await sync.query("delete from ad_day where ad_account_id = '1' and day = '2026-12-20'");
    await sync.query("commit");
    expect(await failed).toBeNull();
    expect((await watch.query("select purchases from ad_day where purchases is not null")).rowCount).toBe(0);
    // Read for sure: the last sync's 30 days, and before them while no day is without a row.
    expect((await watch.query("select id, stored_since::text since from ad_account order by id")).rows.map((r) => r.since)).toEqual(["2026-10-01", "2026-11-06", "2026-11-21", null]);
  } finally {
    await Promise.allSettled([migration.end(), sync.end(), watch.end()]);
  }
}, 60_000);

it("0057 reads on in parts the accounts whose days already ran out of time", async () => {
  const migration = await connect(name);
  try {
    for (const file of files.filter((f) => f >= "0049" && f < "0057")) for (const statement of statements(file)) await migration.query(statement);
    await migration.query("update ad_account set last_sync_error = case id when '1' then 'deadline' when '2' then 'timeout' end");
    await migration.query("insert into ad_backfill (ad_account_id, status, error, requested_at) values ('1', 'done', null, now()), ('2', 'running', 'timeout', now()), ('3', 'running', 'deadline', now())");
    for (const statement of statements(files.find((f) => f.startsWith("0057")) as string)) await migration.query(statement);
    expect((await migration.query("select id, parts_from from ad_account order by id")).rows.map((r) => r.parts_from)).toEqual([0, null, 0, null]);
  } finally {
    await migration.end();
  }
}, 60_000);

it("0061 marks the keys and sign-ins of assistants that still work, and no others", async () => {
  const migration = await connect(name);
  try {
    for (const file of files.filter((f) => f >= "0058" && f < "0061")) for (const statement of statements(file)) await migration.query(statement);
    await migration.query(`insert into "user" (id, name, email, email_verified, created_at, updated_at) values ('m', 'Ala', 'ala@example.com', true, now(), now())`);
    await migration.query(`insert into api_key (name, scopes, hash, last4, expires_at, revoked_at) values
      ('assistant', '{mcp}', '1', '1111', now() + interval '1 day', null), ('older assistant', '{mcp,write}', '2', '2222', null, null), ('api', '{read,pii:read}', '3', '3333', null, null),
      ('expired', '{mcp}', '4', '4444', now() - interval '1 day', null), ('revoked', '{mcp}', '5', '5555', null, now())`);
    await migration.query("insert into oauth_grant (authorization_code_id, user_id, client_id, scopes, revoked_at) values ('living', 'm', 'c', '{mcp}', null), ('ended', 'm', 'c', '{mcp}', now())");
    for (const statement of statements(files.find((f) => f.startsWith("0061")) as string)) await migration.query(statement);
    expect((await migration.query("select name from api_key where widened_at between now() - interval '1 minute' and now() order by name")).rows.map((r) => r.name)).toEqual(["assistant", "older assistant"]);
    expect((await migration.query("select authorization_code_id id from oauth_grant where widened_at is not null")).rows.map((r) => r.id)).toEqual(["living"]);
  } finally {
    await migration.end();
  }
}, 60_000);
