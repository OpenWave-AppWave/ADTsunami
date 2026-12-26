import { readdirSync } from "node:fs";
import { expect, it } from "vitest";
import journal from "../../drizzle/meta/_journal.json";

// Drizzle runs only what is newer than the last migration a database had: an older time would be passed over in silence.
it("every migration is newer than the one before it, and every file is in the journal", () => {
  const { entries } = journal;
  expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
  expect(entries.filter((e, i) => i > 0 && e.when <= entries[i - 1].when)).toEqual([]);
  expect(readdirSync("drizzle").filter((f) => f.endsWith(".sql")).sort()).toEqual(entries.map((e) => `${e.tag}.sql`));
});
