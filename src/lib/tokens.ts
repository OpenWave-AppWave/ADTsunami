import { createHash, randomBytes } from "node:crypto";

/** 256-bit invite token for the link; only its SHA-256 is stored. */
export function createInviteToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashInviteToken(token) };
}

export const hashInviteToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** 16 URL-safe characters (96 bits) handed to a locked-out teammate. */
export const createTemporaryPassword = () => randomBytes(12).toString("base64url");
