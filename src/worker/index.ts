import { PgBoss } from "pg-boss";
import { runAdsSync } from "@/lib/ads-sync";

// Fail at start, not at the first sync: credentials need the key material, links need the public URL.
for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
await boss.start();

// Every minute: stale connections are re-listed and up to 5 due accounts synced (each at most 8 minutes).
await boss.createQueue("ads-sync", { expireInSeconds: 900 });
await boss.schedule("ads-sync", "* * * * *", null, { tz: "UTC" });
await boss.work("ads-sync", async () => {
  const s = await runAdsSync();
  if (s.listed + s.claimed) console.log(`ads-sync: listed ${s.listed} connections, synced ${s.synced} of ${s.claimed} accounts`);
});
console.log("worker ready");

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    await boss.stop();
  });
}
