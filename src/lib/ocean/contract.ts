import { z } from "zod";

// Ocean Connect, contract v1: what Mailocean, ADTsunami and Hydrophone say to each other. This folder is identical in
// the three repositories: change it in ADTsunami and copy it, never edit a copy. It imports nothing from the app.

export const CONTRACT_VERSION = 1;
export const APPS = ["mailocean", "adtsunami", "hydrophone"] as const;
export type App = (typeof APPS)[number];

export const EVENTS_PATH = "/api/v1/connections/events";
export const PAIR_PATH = "/api/v1/connections/pair";
export const FILES_PATH = "/api/v1/connections/files";
/** Names the connection whose secret signed the request (the id is the same on both sides). */
export const CONNECTION_HEADER = "ocean-connection";

export const MAX_EVENT_BYTES = 256 * 1024;
export const MAX_EMAIL_CHARS = 100_000;
export const FILE_PART_BYTES = 16 * 1024 * 1024;
export const MAX_RECORDING_BYTES = 1024 ** 3;
export const MAX_RECORDING_MS = 2 * 3_600_000;
export const MAX_TRANSCRIPT_BYTES = 10 * 1024 * 1024;

/** Text as Postgres can store it (no NUL, well-formed); longer than `max` is refused, never cut silently. */
const str = (max: number) => z.string().max(max).transform((v) => v.replace(/\0/g, "").toWellFormed());
const filled = (max: number) => str(max).refine((v) => v.trim() !== "");
const iso = z.iso.datetime();
const id = filled(200);
/** Links are shown to members: http(s) only. A receiver also checks `sameOrigin` with the connection's address. */
const link = str(2000).refine((v) => URL.canParse(v) && ["http:", "https:"].includes(new URL(v).protocol));
const currency = z.string().regex(/^[A-Z]{3}$/);
const minor = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const named = z.object({ id, name: str(500) });
const place = z.object({ id, url: link });

export const ref = z.object({ type: z.enum(["lead", "contact", "person", "deal", "recording"]), id });
export type Ref = z.infer<typeof ref>;

const person = z.object({ name: str(200).nullable(), email: str(320).nullable(), phone: str(200).nullable(), company: str(300).nullable(), title: str(300).nullable() });
const money = { amountMinor: minor.nullable(), currency: currency.nullable() };

/** A finished transcript; also the content of a transcript file. Speakers: 1, 2, … or null. Seconds from the start. */
export const transcript = z.object({
  text: str(5_000_000),
  segments: z.array(z.object({ speaker: z.number().int().nullable(), start: z.number(), end: z.number(), text: str(100_000) })).nullable(),
});
const file = z.object({ sizeBytes: z.number().int().positive(), sha256 });

/** `data` of each event type. Unknown fields are dropped: new ones may appear within v1. */
export const DATA = {
  "record.send": z.object({
    ref,
    url: link,
    person,
    target: z.object({ pipelineId: id, stageId: id, ownerId: id.nullable() }),
    deal: z.object({ title: filled(300), ...money }),
    attribution: z
      .object({ createdAt: iso, platform: str(100).nullable(), organic: z.boolean(), form: named.nullable(), campaign: named.nullable(), adset: named.nullable(), ad: named.nullable() })
      .nullable(),
    answers: z.array(z.object({ question: str(500), answer: str(2000) })).max(50),
    // Written by a stranger: shown as text, kept out of automatic AI. `verified` false: the sender could be forged.
    // `id`: the reply in the sending app; the same reply sent twice is one entry.
    email: z.object({ id, subject: str(1000), from: str(500), receivedAt: iso, body: str(MAX_EMAIL_CHARS), truncated: z.boolean(), verified: z.boolean() }).nullable(),
  }),
  "record.status": z.object({ ref, deal: place, stage: named, state: z.enum(["open", "won", "lost"]), ...money, changedAt: iso }),
  "recording.send": z
    .object({
      ref,
      recording: z.object({ id, fileName: filled(300), mime: filled(100), sizeBytes: z.number().int().positive().max(MAX_RECORDING_BYTES), durationMs: z.number().int().positive().max(MAX_RECORDING_MS).nullable(), sha256, occurredAt: iso }),
      transcript: transcript.nullable(),
      // Instead of `transcript` when that does not fit the event: fetched like the recording.
      transcriptFile: file.extend({ sizeBytes: file.shape.sizeBytes.max(MAX_TRANSCRIPT_BYTES) }).nullable(),
      summary: z.object({ summary: str(20_000), agreements: z.array(str(2000)).max(100), nextSteps: z.array(str(2000)).max(100) }).nullable(),
    })
    .refine((d) => !(d.transcript && d.transcriptFile)),
  "recording.status": z.object({ recordingId: id, state: z.enum(["stored", "failed"]), url: link.nullable(), code: str(100).nullable() }),
  "campaign.enroll": z.object({
    ref,
    url: link,
    person: person.omit({ title: true }).extend({ email: filled(320) }),
    campaignId: id,
    // The state the member saw: a campaign started since then would mail people nobody agreed to.
    expectedState: z.enum(["draft", "active", "paused"]),
    consents: z.array(z.object({ key: str(300), checked: z.boolean() })).max(50),
    basis: z.object({ confirmed: z.literal(true), confirmedAt: iso }),
  }),
  // `ref`: the erased record in the sending app; `peer`: the receiver's record it belonged to. Scope `deal` asks nothing
  // about the person: it only gives the stage back to the source.
  "record.erased": z.object({ scope: z.enum(["person", "deal", "recording"]), ref, peer: ref.nullable() }),
  "connection.verify": z.object({}),
  "connection.closed": z.object({}),
  "options.get": z.object({ kind: z.enum(["deals", "campaigns"]) }),
} as const;

export type EventType = keyof typeof DATA;
export type EventData<T extends EventType> = z.infer<(typeof DATA)[T]>;
export const EVENT_TYPES = Object.keys(DATA) as EventType[];

/** `result` of the answer to each event type. */
export const RESULT = {
  "record.send": z.object({ person: place, deal: place, created: z.object({ person: z.boolean(), deal: z.boolean() }) }),
  "record.status": z.object({}),
  // Accepted: the file is fetched afterwards and `recording.status` says how it ended.
  "recording.send": z.object({}),
  "recording.status": z.object({}),
  "campaign.enroll": z.object({ contact: place, outcome: z.enum(["enrolled", "already_enrolled"]), campaignState: z.enum(["draft", "active", "paused"]) }),
  "record.erased": z.object({}),
  // `baseUrl`: the address the code was pasted with. The app that made the code requires it to be its own; otherwise a
  // site in between could pass the pairing on and learn both secrets.
  "connection.verify": z.object({ app: z.enum(APPS), contractVersion: z.number().int(), baseUrl: str(300) }),
  "connection.closed": z.object({}),
  "options.get": z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("deals"), pipelines: z.array(named.extend({ stages: z.array(named) })), members: z.array(named.extend({ email: str(320) })) }),
    z.object({ kind: z.literal("campaigns"), accepts: z.boolean(), campaigns: z.array(named.extend({ state: z.enum(["draft", "active", "paused"]) })) }),
  ]),
} as const satisfies Record<EventType, z.ZodType>;
export type EventResult<T extends EventType> = z.infer<(typeof RESULT)[T]>;

/** Questions: they change nothing, so they skip the inbox and are always answered fresh. */
export const isQuery = (type: EventType) => type === "options.get" || type === "connection.verify";

export const envelope = z.object({
  // Equal to the signed `webhook-id` header; a retry keeps it.
  id: z.uuid(),
  type: z.string().min(1).max(100),
  version: z.literal(CONTRACT_VERSION),
  occurredAt: iso,
  // The app in which the change was made: an event never travels back to it.
  origin: z.enum(APPS),
  actor: z.object({ name: str(200), email: str(320) }).nullable(),
  data: z.unknown(),
});
export type Envelope = z.infer<typeof envelope>;
export type OceanEvent = { [T in EventType]: { type: T; event: Omit<Envelope, "data"> & { data: EventData<T> } } }[EventType];

/**
 * Reads a verified body. `unknown_type` is answered 200 `ignored` (a newer app), `invalid` 400. An enrolment without a
 * member behind it is invalid: somebody has to answer for the basis.
 */
export function parseEvent(body: unknown): ({ ok: true } & OceanEvent) | { ok: false; error: "invalid" | "unknown_type" } {
  const outer = envelope.safeParse(body);
  if (!outer.success) return { ok: false, error: "invalid" };
  const { type } = outer.data;
  if (!Object.hasOwn(DATA, type)) return { ok: false, error: "unknown_type" };
  const data = DATA[type as EventType].safeParse(outer.data.data);
  if (!data.success || (type === "campaign.enroll" && !outer.data.actor)) return { ok: false, error: "invalid" };
  return { ok: true, type, event: { ...outer.data, data: data.data } } as { ok: true } & OceanEvent;
}

/** `text` cut to at most `max` characters, never in the middle of one. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * The body to sign and send. An email too long for the contract or for `MAX_EVENT_BYTES` is cut and marked `truncated`;
 * anything else that does not fit is `too_large` (a transcript then travels as a file).
 */
export function buildEvent<T extends EventType>(input: { id: string; type: T; origin: App; actor: Envelope["actor"]; occurredAt: Date; data: EventData<T> }): { ok: true; body: string } | { ok: false; error: "invalid" | "too_large" } {
  const event = { id: input.id, type: input.type, version: CONTRACT_VERSION, occurredAt: input.occurredAt.toISOString(), origin: input.origin, actor: input.actor };
  const email = input.type === "record.send" ? (input.data as EventData<"record.send">).email : null;
  const compose = (chars: number) => {
    if (!email) return JSON.stringify({ ...event, data: input.data });
    const body = cut(email.body, chars);
    return JSON.stringify({ ...event, data: { ...input.data, email: { ...email, body, truncated: email.truncated || body.length < email.body.length } } });
  };
  const fits = (body: string) => Buffer.byteLength(body) <= MAX_EVENT_BYTES;
  let chars = MAX_EMAIL_CHARS;
  let body = compose(chars);
  if (!fits(body) && email) {
    // The longest prefix that fits: bytes per character vary (UTF-8, JSON escapes), so it is searched for.
    let low = 0;
    let high = chars;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits(compose(middle))) low = middle;
      else high = middle - 1;
    }
    chars = low;
    body = compose(chars);
  }
  if (!fits(body)) return { ok: false, error: "too_large" };
  return parseEvent(JSON.parse(body)).ok ? { ok: true, body } : { ok: false, error: "invalid" };
}

/** Codes that end an event: sending it again would change nothing. A new attempt by a member is a new event. */
export const REJECTIONS = [
  "invalid",
  "not_found",
  "erased_here",
  "enroll_disabled",
  "suppressed",
  "invalid_email",
  "campaign_missing",
  "campaign_state_changed",
  // The campaign needs an AI-written line for this person and its template has no text to fall back on.
  "needs_ai_line",
  "target_missing",
  "unsupported",
] as const;
export type Rejection = (typeof REJECTIONS)[number];

/** The answer to an accepted event (HTTP 200); a refusal is a 4xx with `errorBody`. */
export const eventReply = z.object({ status: z.enum(["applied", "duplicate", "ignored"]), result: z.unknown() });
export type EventReply = z.infer<typeof eventReply>;
export const errorBody = (code: string, message: string) => ({ error: { code, message } });
export const errorReply = z.object({ error: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/) }) });

// ---- Pairing

const secret = z.string().regex(/^whsec_[A-Za-z0-9+/]{43}=$/);
export const pairRequest = z.object({
  code: z.string().max(200),
  // Chosen by the app that pastes the code and used by both sides from then on.
  connectionId: z.uuid(),
  app: z.enum(APPS),
  baseUrl: z.string().max(300),
  // Signs what the app that made the code sends to the one that pastes it.
  secret,
  contractVersion: z.number().int(),
});
export type PairRequest = z.infer<typeof pairRequest>;
/** `secret` signs the other direction. */
export const pairReply = z.object({ app: z.enum(APPS), secret, contractVersion: z.number().int() });
export type PairReply = z.infer<typeof pairReply>;

/** Body of a signed file request (`FILES_PATH`); the answer is the raw bytes from `offset`, at most `FILE_PART_BYTES`. */
export const fileRequest = z.object({ recordingId: id, file: z.enum(["recording", "transcript"]), offset: z.number().int().min(0).max(MAX_RECORDING_BYTES) });
export type FileRequest = z.infer<typeof fileRequest>;

// ---- Helpers

/** Whether a link received over a connection leads to that app. */
export const sameOrigin = (url: string, baseUrl: string) => URL.canParse(url) && new URL(url).origin === new URL(baseUrl).origin;

// ISO 4217, written out: Intl's figures differ from it (HUF has 0 there) and change with the runtime, and an amount must
// mean the same in every app.
const NO_MINOR_UNIT = "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" ");
const THREE_PLACES = "BHD IQD JOD KWD LYD OMR TND".split(" ");

/** Decimal places of a currency's smallest unit; null when the code is not one. */
export function minorDigits(code: string): number | null {
  if (!/^[A-Z]{3}$/.test(code)) return null;
  return NO_MINOR_UNIT.includes(code) ? 0 : THREE_PLACES.includes(code) ? 3 : 2;
}

/** A decimal as the database stores it ("1900.00") in the currency's smallest unit; null when it cannot be expressed. */
export function toMinor(decimal: string, code: string): number | null {
  const places = minorDigits(code);
  const match = /^(\d{1,15})(?:\.(\d+))?$/.exec(decimal);
  if (places === null || !match) return null;
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > places) return null;
  const value = Number(match[1] + fraction.padEnd(places, "0"));
  return Number.isSafeInteger(value) ? value : null;
}

/** The smallest unit back as a decimal with 2 places at least ("1900.00"). */
export function fromMinor(value: number, code: string): string | null {
  const places = minorDigits(code);
  if (places === null || !Number.isSafeInteger(value) || value < 0) return null;
  const all = String(value).padStart(places + 1, "0");
  const whole = places ? all.slice(0, -places) : all;
  // Two places whenever they are enough: that is how the apps store amounts.
  return `${whole}.${(places ? all.slice(-places) : "").padEnd(2, "0").replace(/^(\d\d)0$/, "$1")}`;
}
