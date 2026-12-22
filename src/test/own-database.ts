import { execFileSync } from "node:child_process";
import { Client } from "pg";
import "./load-env";

/** A database of its own for each run of `pnpm test:db`: nothing the tests delete is anybody else's, and the worker does not see it. */
export default async function ownDatabase() {
  const url = new URL(process.env.DATABASE_URL as string);
  const admin = new Client({ connectionString: url.href });
  await admin.connect();
  const name = `adtsunami_test_${process.pid}`;
  await admin.query(`create database ${name}`);
  url.pathname = `/${name}`;
  process.env.DATABASE_URL = url.href;
  const drop = async () => {
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  };
  try {
    execFileSync("pnpm", ["db:migrate"], { stdio: ["ignore", "ignore", "inherit"], env: process.env });
  } catch (error) {
    await drop();
    throw error;
  }
  return drop;
}
