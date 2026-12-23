import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { deriveKey } from "@/lib/ocean/signature";

// Stored form: v1.<keyId>.<iv>.<ciphertext>.<tag>, base64url. The AAD binds a value to its row and field.
const FORMAT = "v1";
type Key = { id: string; key: Buffer };

function parseKeys(raw: string | undefined): Key[] {
  if (!raw) throw new Error("ENCRYPTION_KEYS is not set");
  const keys = raw.split(",").map((entry) => {
    const [id, value] = entry.trim().split(":");
    const key = Buffer.from(value ?? "", "base64");
    if (!id || !/^[A-Za-z0-9]+$/.test(id) || key.length !== 32) {
      throw new Error("ENCRYPTION_KEYS entries must look like <id>:<base64 of 32 bytes>");
    }
    return { id, key };
  });
  if (new Set(keys.map((k) => k.id)).size !== keys.length) throw new Error("ENCRYPTION_KEYS has duplicate key ids");
  return keys;
}

let cache: { raw: string | undefined; keys: Key[] } | undefined;
function keys(): Key[] {
  const raw = process.env.ENCRYPTION_KEYS;
  if (cache && cache.raw === raw) return cache.keys;
  cache = { raw, keys: parseKeys(raw) };
  return cache.keys;
}

/**
 * Keys for fingerprints of one purpose (`fingerprint`, `piiHmac`), derived from every ENCRYPTION_KEYS entry, the current
 * one first: write with the first, look up with all, and a rotated key still finds what was stored before.
 */
export const derivedKeys = (purpose: string): Buffer[] => keys().map(({ key }) => deriveKey(key, purpose));

export function encryptSecret(plaintext: string, aad: string): string {
  const { id, key } = keys()[0];
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [FORMAT, id, iv.toString("base64url"), ciphertext.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** Whether a stored secret still opens (its key may be gone from ENCRYPTION_KEYS), for the page that offers to replace it. */
export function readable(stored: string, aad: string): boolean {
  try {
    decryptSecret(stored, aad);
    return true;
  } catch {
    return false;
  }
}

export function decryptSecret(stored: string, aad: string): string {
  const [format, id, iv, ciphertext, tag] = stored.split(".");
  if (format !== FORMAT || !iv || !ciphertext || !tag) throw new Error("unsupported secret format");
  const entry = keys().find((k) => k.id === id);
  if (!entry) throw new Error(`no encryption key with id ${id}`);
  const decipher = createDecipheriv("aes-256-gcm", entry.key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}
