import { compose, sql } from "./mail";
import { PUBLISHED, REMOTE } from "./stack";

/**
 * Specs create a fresh member each (unique @example.com address) and never remove them. Members left by earlier runs
 * still receive every team email (notifications go to all active members), which slows mail tests down run after run:
 * they are deactivated here. Members created in the last hour are kept (another run may still use them).
 */
export default function globalSetup() {
  // Another target (production smoke) has no local database to tidy.
  if (REMOTE) return;
  // The specs reach a stack by its ports and by its project name: both must mean the same one.
  for (const [service, inside, port] of PUBLISHED) {
    const at = compose("port", service, inside).trim();
    if (at !== `127.0.0.1:${port}`) throw new Error(`${service} of this Compose project is on ${at}, but the specs would use port ${port}: set COMPOSE_PROJECT_NAME and the ports of one stack.`);
  }
  sql(`update "user" set deactivated_at = now() where deactivated_at is null and email like '%@example.com' and created_at < now() - interval '1 hour';`);
}
