import { Client } from "pg";
import "./load-env";

// Runs before every file of `pnpm test:db`: a fresh copy of the migrated database, so files may run side by side and in
// any order. It takes the place of the copy the file before it in this pool slot left.
const url = new URL(process.env.DATABASE_URL as string);
const name = `${process.env.TEST_TEMPLATE}_${process.env.VITEST_POOL_ID}`;
const admin = new Client({ connectionString: url.href });
await admin.connect();
await admin.query(`drop database if exists ${name} with (force)`);
await admin.query(`create database ${name} template ${process.env.TEST_TEMPLATE}`);
await admin.end();
url.pathname = `/${name}`;
process.env.DATABASE_URL = url.href;
