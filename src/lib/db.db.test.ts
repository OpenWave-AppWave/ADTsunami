import { sql } from "drizzle-orm";
import { Client } from "pg";
import { expect, it, vi } from "vitest";
import { db, foldedLike } from "@/lib/db";

// Without a listener either of these ends the process (here: the test run).
it("outlives connections the database ends, idle ones and one held by a transaction", async () => {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((line) => void lines.push(String(line)));
  const admin = new Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  const end = async (pid: number) => {
    await admin.query("select pg_terminate_backend($1)", [pid]);
    await vi.waitFor(async () => expect((await admin.query("select 1 from pg_stat_activity where pid = $1", [pid])).rowCount).toBe(0));
    await new Promise((done) => setTimeout(done, 100));
  };
  const pid = async (conn: Pick<typeof db, "execute">) => (await conn.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0].pid;
  try {
    await end(await pid(db));
    await expect(db.transaction(async (tx) => {
      await end(await pid(tx));
      await tx.execute(sql`select 1`);
    })).rejects.toThrow();
    expect((await db.execute(sql`select 1 as n`)).rows).toEqual([{ n: 1 }]);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => /^database connection lost \(\w+\)$/.test(line)), lines.join("\n")).toBe(true);
  } finally {
    spy.mockRestore();
    await admin.end();
  }
});

it("searches text without regard to accents, letter case and the kind of dash", async () => {
  const finds = async (name: string, typed: string) => (await db.execute<{ found: boolean }>(sql`select ${foldedLike(sql`${name}::text`, typed)} as found`)).rows[0].found;
  const name = "Pompy ciepła – Łódź i „Kujawy”";
  for (const typed of ["ciepla", "CIEPŁA", "pompy ciepła -", "lodz", 'i "kuj', "Łódź"]) expect(await finds(name, typed), typed).toBe(true);
  expect(await finds(name.normalize("NFD"), "ciepla - lodz")).toBe(true);
  expect(await finds(name, "ciepły")).toBe(false);
  // What means something to LIKE is a letter like any other.
  expect(await finds("Rabat 100%_x", "100%_")).toBe(true);
  for (const typed of ["1%0", "R_bat", "\\"]) expect(await finds("Rabat 100", typed), typed).toBe(false);
});
