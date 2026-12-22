import { randomUUID } from "node:crypto";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { CONNECTION_HEADER, errorReply, EVENTS_PATH, FILE_PART_BYTES, FILES_PATH, type FileRequest, MAX_EVENT_BYTES } from "./contract";
import { signedHeaders } from "./signature";

// The only way out to an address a member typed: https on port 443, to the address that passed the check, no redirects.

export type ClientDeps = {
  /** Resolves a host and throws `{ code }` when one of its addresses is not public (net-guard's `resolvePublicHost`). */
  resolvePublicHost: (host: string) => Promise<string>;
  /** Local tests only: exact host names that may be private, use http and any port. */
  testHosts?: readonly string[];
};
export type ClientError = "invalid_address" | "address_not_allowed" | "host_not_found" | "connection_failed" | "tls_error" | "timeout" | "too_large" | "redirected";
export type JsonResult = { ok: true; status: number; /** Null when it is not JSON. */ body: unknown; retryAfterS: number | null } | { ok: false; error: ClientError };
export type Peer = { id: string; baseUrl: string; secret: string };

const TIMEOUT_MS = 10_000;
const FILE_TIMEOUT_MS = 120_000;

/** An app's address as `https://host`: no path, credentials, query or other port. Null when it is not one. */
export function parseBaseUrl(value: string, testHosts: readonly string[] = []): string | null {
  if (!URL.canParse(value.trim())) return null;
  const url = new URL(value.trim());
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  if (testHosts.includes(url.hostname)) return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  return url.protocol === "https:" && !url.port ? url.origin : null;
}

function errorOf(error: unknown): ClientError {
  const { name, code = "" } = error as { name?: string; code?: string };
  if (name === "TimeoutError" || name === "AbortError" || /TIMEDOUT/.test(code)) return "timeout";
  if (code === "too_large") return "too_large";
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) return "tls_error";
  return "connection_failed";
}

type Answer = { ok: true; status: number; headers: IncomingMessage["headers"]; size: number; bytes: Buffer } | { ok: false; error: ClientError };

type Sink = (chunk: Buffer) => unknown;

/** One POST. With `sink` the bytes of a 200 answer go there as they come; anything else is collected (up to `maxBytes`). */
async function post(deps: ClientDeps, baseUrl: string, path: string, body: string, headers: Record<string, string>, timeoutMs: number, maxBytes: number, sink?: Sink): Promise<Answer> {
  const origin = parseBaseUrl(baseUrl, deps.testHosts);
  if (!origin) return { ok: false, error: "invalid_address" };
  const url = new URL(path, origin);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // One limit for all of it: a name server that does not answer would otherwise hold the caller as long as it likes.
  const signal = AbortSignal.timeout(timeoutMs);
  let lookup: LookupFunction | undefined;
  if (!deps.testHosts?.includes(url.hostname)) {
    let address: string;
    try {
      address = await Promise.race([deps.resolvePublicHost(host), new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
    } catch (error) {
      if (signal.aborted) return { ok: false, error: "timeout" };
      return { ok: false, error: (error as { code?: string }).code === "address_not_allowed" ? "address_not_allowed" : "host_not_found" };
    }
    // The socket goes to the vetted address, so a second DNS answer cannot move it; TLS still checks the host name.
    const family = isIP(address);
    lookup = (_name, options, done) => (options.all ? done(null, [{ address, family }]) : done(null, address, family));
  }
  try {
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      (url.protocol === "https:" ? httpsRequest : httpRequest)(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json", ...headers, "Content-Length": Buffer.byteLength(body) },
          signal,
          agent: false,
          ...(lookup && { lookup }),
          ...(!isIP(host) && { servername: host }),
        },
        resolve,
      )
        .on("error", reject)
        // Without an answer or an error: a server that switches protocols (101) ends in this alone.
        .on("close", () => reject(new Error("closed")))
        .end(body);
    });
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400) {
      response.destroy();
      return { ok: false, error: "redirected" };
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > maxBytes) {
        response.destroy();
        return { ok: false, error: "too_large" };
      }
      if (sink && status === 200) await sink(chunk);
      else chunks.push(chunk);
    }
    return { ok: true, status, headers: response.headers, size, bytes: Buffer.concat(chunks) };
  } catch (error) {
    // A timeout in the middle of an answer looks like a reset connection.
    return { ok: false, error: signal.aborted ? "timeout" : errorOf(error) };
  }
}

function json(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
}

/** Posts JSON to an app's address. Never throws; errors are codes without the address or the content. */
export async function postJson(deps: ClientDeps, baseUrl: string, path: `/${string}`, body: string, { headers = {}, timeoutMs = TIMEOUT_MS, maxBytes = MAX_EVENT_BYTES }: { headers?: Record<string, string>; timeoutMs?: number; maxBytes?: number } = {}): Promise<JsonResult> {
  const answer = await post(deps, baseUrl, path, body, headers, timeoutMs, maxBytes);
  if (!answer.ok) return answer;
  const after = Number(answer.headers["retry-after"]);
  return { ok: true, status: answer.status, body: json(answer.bytes), retryAfterS: Number.isFinite(after) && after > 0 ? Math.ceil(after) : null };
}

const signed = (peer: Peer, id: string, body: string) => ({ ...signedHeaders(peer.secret, id, body), [CONNECTION_HEADER]: peer.id });

/** Sends one built event (`buildEvent`) over a connection, signed now. */
export const postEvent = (deps: ClientDeps, peer: Peer, eventId: string, body: string): Promise<JsonResult> => postJson(deps, peer.baseUrl, EVENTS_PATH, body, { headers: signed(peer, eventId, body) });

export type FilePart = { ok: true; /** Bytes given to the sink. */ size: number } | { ok: false; error: ClientError | "refused"; /** The other app's code, e.g. `not_found`. */ code: string | null };

/**
 * Streams one part of a file (at most 16 MB) from `offset` into `sink`, never holding it in memory. After a failure the
 * sink may have got some bytes: cut the file back to `offset` and ask again. A `sink` that throws (a full disk) ends the
 * part as `connection_failed`. Check the size and SHA-256 once all parts are there.
 */
export async function fetchFilePart(deps: ClientDeps, peer: Peer, input: FileRequest, sink: Sink): Promise<FilePart> {
  const body = JSON.stringify(input);
  const answer = await post(deps, peer.baseUrl, FILES_PATH, body, { ...signed(peer, randomUUID(), body), Accept: "application/octet-stream" }, FILE_TIMEOUT_MS, FILE_PART_BYTES, sink);
  if (!answer.ok) return { ok: false, error: answer.error, code: null };
  if (answer.status === 200) return { ok: true, size: answer.size };
  return { ok: false, error: "refused", code: errorReply.safeParse(json(answer.bytes)).data?.error.code ?? null };
}
