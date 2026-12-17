import { execFileSync } from "node:child_process";

/**
 * Specs create a fresh member each (unique @example.com address) and never remove them. Members left by earlier runs
 * still receive every team email (notifications go to all active members), which slows mail tests down run after run:
 * they are deactivated here. Members created in the last hour are kept (another run may still use them).
 */
export default function globalSetup() {
  // Another target (production smoke) has no local database to tidy.
  if (process.env.BASE_URL) return;
  execFileSync(
    "docker",
    ["compose", "exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-c", `update "user" set deactivated_at = now() where deactivated_at is null and email like '%@example.com' and created_at < now() - interval '1 hour';`],
    { encoding: "utf8" },
  );
}
