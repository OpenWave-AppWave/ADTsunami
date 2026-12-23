import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { type Allowed, provePassword, type Result, type SignedIn, stillProven } from "@/lib/team";

/**
 * For what lets somebody in, puts somebody out or outlives a session (an invite, a key, a connected app): a session alone
 * (a stolen cookie) is not enough, the member gives their own password. `act` asks `allowed` again when it saves.
 */
export async function withOwnPassword<T extends object>(ownPassword: unknown, act: (by: SignedIn, allowed: Allowed) => Promise<Result<T>>): Promise<Result<T>> {
  const { user, session } = await requireMember();
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" };
  const by = { id: user.id, sessionId: session.id };
  const proof = await withoutQueryValues(provePassword(by, own.data));
  if (!proof.ok) return proof;
  return withoutQueryValues(act(by, (tx) => stillProven(tx, by, proof.hash)));
}
