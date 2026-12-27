import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import journal from "../../drizzle/meta/_journal.json";

// Drizzle runs only what is newer than the last migration a database had: an older time would be passed over in silence.
it("every migration is newer than the one before it, and every file is in the journal", () => {
  const { entries } = journal;
  expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
  expect(entries.filter((e, i) => i > 0 && e.when <= entries[i - 1].when)).toEqual([]);
  expect(readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()).toEqual(entries.map((e) => `${e.tag}.sql`));
});

// `drizzle-kit generate` drops whatever left the schema, also in a migration made for something else. Data is gone for good
// then, and the version before no longer runs: only a migration named here, after somebody said yes to it, may do that.
const MAY_DROP: string[] = [];
it("no migration drops a table or a column unless it was allowed to", () => {
  const drops = readdirSync("drizzle").filter((f) => f.endsWith(".sql") && /\bdrop\s+(table|column)\b/i.test(readFileSync(`drizzle/${f}`, "utf8"))).sort();
  expect(drops).toEqual(MAY_DROP);
});
