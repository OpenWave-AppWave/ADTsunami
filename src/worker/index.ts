import { PgBoss } from "pg-boss";
import { runAdsSync } from "@/lib/ads-sync";

// Fail at start, not at the first sync: credentials need the key material, links need the public URL.
for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
await boss.start();

/** Each run returns a log line, or null when there is nothing worth logging. */
const schedules: { name: string; cron: string; expireInSeconds: number; run: () => Promise<string | null> }[] = [
  // Every minute: stale connections are re-listed and up to 5 due accounts synced (each at most 8 minutes).
  {
    name: "ads-sync",
    cron: "* * * * *",
    expireInSeconds: 900,
    run: async () => {
      const s = await runAdsSync();
      return s.listed + s.claimed ? `listed ${s.listed} connections, synced ${s.synced} of ${s.claimed} accounts` : null;
    },
  },
];
for (const { name, cron, expireInSeconds, run } of schedules) {
  await boss.createQueue(name, { expireInSeconds });
  await boss.schedule(name, cron, null, { tz: "UTC" });
  await boss.work(name, async () => {
    const line = await run();
    if (line) console.log(`${name}: ${line}`);
  });
}
console.log("worker ready");

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    await boss.stop();
  });
}
