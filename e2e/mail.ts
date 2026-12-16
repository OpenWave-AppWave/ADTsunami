import { execFileSync } from "node:child_process";
import { ImapFlow } from "imapflow";

// Helpers for mail e2e against GreenMail (compose.override.yaml): IMAPS on the loopback, self-signed.

export const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { encoding: "utf8" });
export const sql = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-c", statement);

/** Messages GreenMail delivered to an address (GreenMail creates the account with password = address). */
export async function inbox(address: string) {
  // GreenMail's self-signed test certificate on the loopback; never used outside e2e.
  const client = new ImapFlow({ host: "127.0.0.1", port: 3994, secure: true, tls: { rejectUnauthorized: false }, auth: { user: address, pass: address }, logger: false });
  await client.connect();
  try {
    await client.mailboxOpen("INBOX");
    const messages: { subject: string; source: string }[] = [];
    for await (const m of client.fetch("1:*", { envelope: true, source: true })) messages.push({ subject: m.envelope?.subject ?? "", source: m.source?.toString() ?? "" });
    return messages;
  } finally {
    await client.logout();
  }
}
/** Body text of a quoted-printable message (Polish characters arrive encoded). */
export const decodedBody = (source: string) => {
  const body = source.slice(source.indexOf("\r\n\r\n") + 4).replace(/=\r\n/g, "");
  return Buffer.from(body.replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1").toString("utf8");
};
