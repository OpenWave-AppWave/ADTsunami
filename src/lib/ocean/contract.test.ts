import { describe, expect, it } from "vitest";
import { buildEvent, cut, type EventData, EVENT_TYPES, fileRequest, fromMinor, MAX_EVENT_BYTES, pairRequest, parseEvent, RESULT, sameOrigin, toMinor } from "./contract";
import invalid from "./fixtures/events.invalid.json";
import valid from "./fixtures/events.valid.json";

describe("events", () => {
  it.each(valid)("accepts $name", ({ body }) => {
    expect(parseEvent(body)).toMatchObject({ ok: true, type: body.type, event: { id: body.id } });
  });

  it.each(invalid)("refuses $name", ({ body }) => {
    expect(parseEvent(body)).toEqual({ ok: false, error: "invalid" });
  });

  it("has a valid example and a result for every type", () => {
    expect([...new Set(valid.map((v) => v.body.type))].sort()).toEqual([...EVENT_TYPES].sort());
    expect(Object.keys(RESULT).sort()).toEqual([...EVENT_TYPES].sort());
  });

  it("tells a newer app's event from a broken one", () => {
    expect(parseEvent({ ...valid[0].body, type: "record.future" })).toEqual({ ok: false, error: "unknown_type" });
    expect(parseEvent({ ...valid[0].body, type: "toString" })).toEqual({ ok: false, error: "unknown_type" });
  });

  it("drops NUL and unknown fields, so what arrives can be stored", () => {
    const body = structuredClone(valid[0].body) as { data: { person: { name: string }; extra?: number } };
    body.data.person.name = "Jan\0 X\ud800";
    body.data.extra = 1;
    const parsed = parseEvent(body);
    expect(parsed).toMatchObject({ event: { data: { person: { name: "Jan X\ufffd" } } } });
    expect(JSON.stringify(parsed)).not.toContain("extra");
  });
});

describe("buildEvent", () => {
  const reply = valid.find((v) => v.name === "record.send from a mail reply")!.body;
  const data = reply.data as unknown as EventData<"record.send">;
  const build = (body: string) => buildEvent({ id: reply.id, type: "record.send", origin: "mailocean", actor: reply.actor, occurredAt: new Date(reply.occurredAt), data: { ...data, email: { ...data.email!, body } } });
  const sent = (built: ReturnType<typeof build>) => (built.ok ? (JSON.parse(built.body) as { data: { email: { body: string; truncated: boolean } } }).data.email : null);

  it("round-trips an event unchanged", () => {
    const built = build("Dzień dobry");
    expect(sent(built)).toMatchObject({ body: "Dzień dobry", truncated: false });
    expect(built.ok && parseEvent(JSON.parse(built.body)).ok).toBe(true);
  });

  it("cuts a long email to the contract's length and says so", () => {
    expect(sent(build("a".repeat(100_001)))).toMatchObject({ body: "a".repeat(100_000), truncated: true });
    expect(sent(build("a".repeat(100_000)))).toMatchObject({ truncated: false });
  });

  it("cuts further when the bytes do not fit, never inside a character", () => {
    for (const unit of ["漢", "\n\"", "😀"]) {
      const built = build(unit.repeat(100_000 / unit.length));
      const fits = built.ok && Buffer.byteLength(built.body) <= MAX_EVENT_BYTES;
      expect(fits).toBe(true);
      expect(sent(built)?.body.isWellFormed()).toBe(true);
    }
    expect(sent(build("漢".repeat(100_000)))?.truncated).toBe(true);
  });

  it("reports a transcript that needs its own file", () => {
    const recording = valid.find((v) => v.name === "recording.send with transcript and summary")!.body;
    const big = { ...(recording.data as unknown as EventData<"recording.send">), transcript: { text: "a".repeat(MAX_EVENT_BYTES), segments: null } };
    expect(buildEvent({ id: recording.id, type: "recording.send", origin: "adtsunami", actor: recording.actor, occurredAt: new Date(), data: big })).toEqual({ ok: false, error: "too_large" });
  });

  it("refuses data the receiver would refuse", () => {
    expect(buildEvent({ id: "1", type: "connection.closed", origin: "adtsunami", actor: null, occurredAt: new Date(), data: {} })).toEqual({ ok: false, error: "invalid" });
  });
});

describe("requests outside events", () => {
  it("checks pairing and file requests", () => {
    const pair = { code: "ocp_x", connectionId: "0b6f0c52-6a7e-4b43-9d0e-2f8f4b0f3a11", app: "hydrophone", baseUrl: "https://a.example", secret: `whsec_${"A".repeat(43)}=`, contractVersion: 1 };
    expect(pairRequest.safeParse(pair).success).toBe(true);
    expect(pairRequest.safeParse({ ...pair, secret: "short" }).success).toBe(false);
    expect(fileRequest.safeParse({ recordingId: "r", file: "recording", offset: 0 }).success).toBe(true);
    for (const offset of [-1, 1.5, 1024 ** 3 + 1]) expect(fileRequest.safeParse({ recordingId: "r", file: "recording", offset }).success).toBe(false);
    expect(fileRequest.safeParse({ recordingId: "r", file: "../etc", offset: 0 }).success).toBe(false);
  });
});

describe("helpers", () => {
  it("converts money by the currency's own decimals", () => {
    expect([toMinor("1900.00", "PLN"), toMinor("0.5", "EUR"), toMinor("1900.00", "JPY"), toMinor("1.234", "KWD")]).toEqual([190000, 50, 1900, 1234]);
    expect([toMinor("1900.50", "JPY"), toMinor("1.234", "PLN"), toMinor("-1", "PLN"), toMinor("1", "zł"), toMinor("999999999999999.99", "PLN")]).toEqual([null, null, null, null, null]);
    expect([toMinor("1900.00", "HUF"), fromMinor(190000, "HUF"), fromMinor(1230, "KWD"), fromMinor(1000, "KWD")]).toEqual([190000, "1900.00", "1.23", "1.00"]);
    expect([fromMinor(190000, "PLN"), fromMinor(5, "PLN"), fromMinor(1900, "JPY"), fromMinor(1234, "KWD"), fromMinor(1.5, "PLN")]).toEqual(["1900.00", "0.05", "1900.00", "1.234", null]);
  });

  it("compares origins, not prefixes", () => {
    expect(sameOrigin("https://a.example/leads/1", "https://a.example")).toBe(true);
    expect(sameOrigin("https://a.example.evil.example/", "https://a.example")).toBe(false);
    expect(sameOrigin("nonsense", "https://a.example")).toBe(false);
  });

  it("cuts without splitting a character", () => {
    expect([cut("abc", 3), cut("abcd", 3), cut("ab😀", 3)]).toEqual(["abc", "abc", "ab"]);
  });
});
