import { sql } from "drizzle-orm";

/**
 * Whether a lead (`lead l`) counts: a member may take a troll or a test out of the statistics (`setCounted`). Every query
 * that counts leads for a figure, a verdict, an alert, the AI manager or autopilot asks this; what only shows leads does not.
 */
export const counted = sql`l.excluded_at is null`;
