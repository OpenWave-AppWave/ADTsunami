/** Returns a same-origin relative path for post-sign-in navigation, or "/" for anything else. */
export function safeNext(value: string | null | undefined): string {
  if (!value || !value.startsWith("/")) return "/";
  const base = "http://adtsunami.invalid";
  try {
    const url = new URL(value, base);
    const path = `${url.pathname}${url.search}${url.hash}`;
    // Check the normalised result: "/.//evil.example" parses to the protocol-relative "//evil.example".
    return url.origin === base && !path.startsWith("//") && !path.startsWith("/\\") ? path : "/";
  } catch {
    return "/";
  }
}
