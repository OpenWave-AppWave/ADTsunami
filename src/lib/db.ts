import { type SQL, sql, type SQLWrapper } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle } from "drizzle-orm/node-postgres";
import { fold, LOOKALIKES } from "@/lib/fold";

// Without a timeout a stalled database would hang every request, health checks included.
export const db = drizzle({
  // Queries over an account run for tenths of a second and are planned as if for minutes: compiling them took most of the time.
  // Set once connected: some poolers refuse it as a startup option.
  connection: { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, onConnect: (client) => client.query("set jit = off") },
});

// A connection the database ends (a restart, a failover) is an event, and one nobody listens to ends the process: the
// pool speaks for the idle ones, each client for itself while a transaction holds it.
const dropped = (error: Error & { code?: string }) => console.error(`database connection lost (${error.code ?? error.name})`);
db.$client.on("error", dropped).on("connect", (client) => client.on("error", dropped));

/** Whether a text column holds `typed` anywhere, without regard to accents, letter case and the kind of dash (`fold` on both sides). */
export const foldedLike = (column: SQLWrapper, typed: string): SQL =>
  sql`translate(lower(regexp_replace(normalize(${column}, NFD), ${"[\\u0300-\\u036f]"}, '', 'g')), ${LOOKALIKES.from}, ${LOOKALIKES.to}) like ${`%${fold(typed).replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`;

/**
 * Drizzle errors carry every bound value in their message, and Next.js logs errors that escape an action.
 * Awaits `work` and rethrows query failures as a plain error with only the Postgres code.
 */
export async function withoutQueryValues<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof DrizzleQueryError)) throw error;
    const code = (error.cause as { code?: string } | undefined)?.code ?? "unknown";
    throw new Error(`database query failed (${code})`);
  }
}
