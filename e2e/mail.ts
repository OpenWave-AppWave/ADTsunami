import { execFileSync } from "node:child_process";
import { ImapFlow } from "imapflow";
import { IMAPS } from "./stack";

// Helpers for mail e2e against GreenMail (compose.dev.yaml): IMAPS on the loopback, self-signed.

export const compose = (...args: string[]) => execFileSync("docker", ["compose", ...args], { encoding: "utf8" });
export const sql = (statement: string) => compose("exec", "-T", "db", "psql", "-U", "adtsunami", "-d", "adtsunami", "-c", statement);

/** Fails a spec that uploads at its start, with the reason: below 1 GB of free space the app refuses every upload and PDF report, and says so instead of what the spec waits for. */
export function needsRoom() {
  const free = Number(compose("exec", "-T", "web", "node", "-e", "const s = require('fs').statfsSync('/data/recordings'); console.log(s.bavail * s.bsize)"));
  if (free < 1.1 * 1024 ** 3) throw new Error(`The recordings volume has ${(free / 1024 ** 3).toFixed(2)} GB free and this spec needs 1.1: make room on Docker's disk.`);
}

/** Every ad opens a form read whole a moment ago, and Meta counts no lead beside those a spec stored: the app judges by leads only what it knows them of. After a sync, for ads that exist. */
export function knowLeads() {
  const read = Date.now();
  sql(`update ad set creative = coalesce(creative, '{"format":"image"}') || '{"leadFormId":"6001"}', creative_fetched_at = now() at time zone 'utc';
    update ad_day set results = null, result_type = null;
    insert into app_setting (name, value) values ('leads_cursor_native', '${JSON.stringify({ v: 2, polledAt: read, forms: { 6001: 1 }, readAt: { 6001: read } })}') on conflict (name) do update set value = excluded.value;`);
}

/** Messages GreenMail delivered to an address (GreenMail creates the account with password = address). */
export async function inbox(address: string) {
  // GreenMail's self-signed test certificate on the loopback; never used outside e2e.
  const client = new ImapFlow({ ...IMAPS, secure: true, tls: { rejectUnauthorized: false }, auth: { user: address, pass: address }, logger: false });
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
