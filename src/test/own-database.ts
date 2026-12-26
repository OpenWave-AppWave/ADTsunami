import { execFileSync } from "node:child_process";
import { Client } from "pg";
import "./load-env";

/** The databases of one run of `pnpm test:db`: a migrated one that `file-database.ts` copies for every file. Nothing the tests delete is anybody else's, and the worker does not see it. */
export default async function ownDatabase() {
  const url = new URL(process.env.DATABASE_URL as string);
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const name = (process.env.TEST_TEMPLATE = `adtsunami_test_${process.pid}`);
  const drop = async () => {
    const { rows } = await admin.query<{ datname: string }>("select datname from pg_database where datname = $1 or starts_with(datname, $1 || '_')", [name]);
    for (const { datname } of rows) await admin.query(`drop database if exists ${datname} with (force)`);
    await admin.end();
  };
  try {
    await admin.query(`create database ${name}`);
    url.pathname = `/${name}`;
    execFileSync("pnpm", ["db:migrate"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, DATABASE_URL: url.href } });
  } catch (error) {
    await drop();
    throw error;
  }
  return drop;
}
