import { and, eq, inArray, isNull, like, or } from "drizzle-orm";
import { z } from "zod";
import { lead, piiToken, piiTokenRef } from "@/db/schema";
import { db, withoutQueryValues } from "@/lib/db";
import { findTokens, newToken, type PiiStore, type PiiValue } from "@/lib/ocean/pii";
import { decryptSecret, derivedKeys, encryptSecret } from "@/lib/secrets";

const aad = (token: string) => `pii_token:${token}:value`;
const TRIES = 5;

/** The tokens of values, made where missing and linked to the people they belong to. */
async function issue(values: PiiValue[]): Promise<Map<string, string>> {
  // In one order, so that two answers about the same people cannot wait for each other.
  const byHmac = new Map([...values].sort((a, b) => a.hmac.localeCompare(b.hmac)).map((v) => [v.hmac, v]));
  const leads = [...new Set(values.flatMap(({ subject }) => (z.uuid().safeParse(subject).success ? [subject as string] : [])))];
  return db.transaction(async (tx) => {
    if (leads.length) {
      // Holds back an erasure until the links are stored; a lead erased since it was read gets no token.
      const live = await tx.select({ id: lead.id }).from(lead).where(and(inArray(lead.id, leads), isNull(lead.erasedAt))).orderBy(lead.id).for("share");
      if (live.length !== leads.length) throw new Error("a lead was erased meanwhile");
    }
    const tokens = new Map<string, string>();
    for (let i = 0; tokens.size < byHmac.size; i++) {
      if (i === TRIES) throw new Error("no free token");
      const missing = [...byHmac.values()].filter((v) => !tokens.has(v.hmac));
      if (i > 0) {
        const rows = missing.map((v) => ({ token: newToken(v.kind), v }));
        // A conflict is a value someone else just stored, or a token already taken: the next round tells.
        await tx.insert(piiToken).values(rows.map(({ token, v }) => ({ token, kind: v.kind, valueHmac: v.hmac, valueEnc: encryptSecret(v.value, aad(token)) }))).onConflictDoNothing();
      }
      const found = await tx.select({ token: piiToken.token, hmac: piiToken.valueHmac }).from(piiToken).where(inArray(piiToken.valueHmac, missing.map((v) => v.hmac)));
      for (const row of found) tokens.set(row.hmac, row.token);
    }
    const refs = values.flatMap((v) => (v.subject ? [{ token: tokens.get(v.hmac) as string, subject: v.subject }] : []));
    refs.sort((a, b) => a.token.localeCompare(b.token) || a.subject.localeCompare(b.subject));
    if (refs.length) await tx.insert(piiTokenRef).values(refs).onConflictDoNothing();
    return tokens;
  });
}

async function reveal(tokens: string[]): Promise<Map<string, string>> {
  if (!tokens.length) return new Map();
  const rows = await db.select({ token: piiToken.token, value: piiToken.valueEnc }).from(piiToken).where(inArray(piiToken.token, tokens));
  return new Map(rows.map((r) => [r.token, decryptSecret(r.value, aad(r.token))]));
}

export const tokens: { store: PiiStore; readonly hmacKey: Buffer } = {
  store: { issue: (values) => withoutQueryValues(issue(values)), reveal: (list) => withoutQueryValues(reveal(list)) },
  get hmacKey() {
    return derivedKeys("pii_token")[0];
  },
};

/**
 * Whether texts for a lead hold the name, company, address or document number of someone who is neither this lead nor a member. Contact data and account
 * numbers may pass: any reading hides them by their look (contract K18).
 */
export async function foreignTokens(texts: unknown, subject: string): Promise<boolean> {
  const found = findTokens(JSON.stringify(texts)).filter((token) => /^\[(?:OSOBA|FIRMA|ADRES|ID)_/.test(token));
  if (!found.length) return false;
  // A member's name may stand anywhere. Their other links say nothing: contact data found in a text is linked to all it is about.
  const names = found.filter((token) => token.startsWith("[OSOBA_"));
  const own = await db.select({ token: piiTokenRef.token }).from(piiTokenRef).where(or(and(eq(piiTokenRef.subject, subject), inArray(piiTokenRef.token, found)), and(like(piiTokenRef.subject, "member:%"), inArray(piiTokenRef.token, names))));
  return new Set(own.map((r) => r.token)).size < new Set(found).size;
}

/** For a signed-in member only: the text with the values back, and how many tokens stand for nobody any more. */
export async function decodeTokens(text: string): Promise<{ text: string; unknown: number }> {
  const found = findTokens(text);
  const values = await tokens.store.reveal(found);
  return { text: found.reduce((all, token) => all.replaceAll(token, () => values.get(token) ?? token), text), unknown: found.length - values.size };
}

/** Whether a token still stands for a lead (tests and the erasure check). */
export const tokensOf = async (subject: string) => (await db.select({ token: piiTokenRef.token }).from(piiTokenRef).where(eq(piiTokenRef.subject, subject))).map((r) => r.token);
