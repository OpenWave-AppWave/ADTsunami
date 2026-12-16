import { isPasswordCompromised } from "better-auth/plugins/haveibeenpwned";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
const BREACH_CHECK_TIMEOUT_MS = 3000;

export type PasswordError = "password_too_short" | "password_too_long" | "password_compromised";

/**
 * Length rule, then the Have I Been Pwned range query (only a 5-character hash prefix leaves the server).
 * The breach check fails open so signing in or onboarding never depends on a third party being up.
 */
export async function validateNewPassword(
  password: string,
  isCompromised: (password: string) => Promise<boolean> = isPasswordCompromised,
): Promise<PasswordError | null> {
  if (password.length < MIN_PASSWORD_LENGTH) return "password_too_short";
  if (password.length > MAX_PASSWORD_LENGTH) return "password_too_long";
  try {
    const compromised = await Promise.race([
      isCompromised(password),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), BREACH_CHECK_TIMEOUT_MS).unref()),
    ]);
    if (compromised) return "password_compromised";
  } catch (error) {
    console.warn("password breach check unavailable, accepted on length only:", error instanceof Error ? error.message : error);
  }
  return null;
}
