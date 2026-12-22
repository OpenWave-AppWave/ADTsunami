import { randomUUID } from "node:crypto";
import { session } from "@/db/schema";
import { db } from "@/lib/db";
import type { SignedIn } from "@/lib/team";

/** A member with a session of an hour, as an action sees them. */
export async function signedIn(id: string): Promise<SignedIn> {
  const sessionId = randomUUID();
  await db.insert(session).values({ id: sessionId, token: randomUUID(), userId: id, expiresAt: new Date(Date.now() + 3_600_000), updatedAt: new Date() });
  return { id, sessionId };
}
