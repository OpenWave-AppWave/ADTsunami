import { afterEach, expect, it, vi } from "vitest";
import { safely } from "@/worker/safely";

afterEach(() => vi.restoreAllMocks());

/** What a handler that fails with `error` leaves: the line in the log and what pg-boss keeps. */
async function left(error: unknown) {
  const log = vi.spyOn(console, "error").mockReset().mockImplementation(() => {});
  const kept: Error = await safely(async (jobs: { name: string }[]) => Promise.reject(jobs && error))([{ name: "notifications" }]).then(
    () => expect.unreachable(),
    (e) => e,
  );
  expect(log).toHaveBeenCalledOnce();
  expect(kept.cause).toBeUndefined();
  return { line: String(log.mock.calls[0]), all: `${log.mock.calls[0]} ${kept.message} ${kept.stack}` };
}

it("says in the log which queue failed, with what and where in our code", async () => {
  const { line } = await left(Object.assign(new Error("duplicate key"), { code: "23505" }));
  expect(line).toMatch(/^notifications failed: Error \(23505\)\n {4}at .*safely\.test\.ts:\d+:\d+/);
  expect((await left(new Error("database query failed (42P01)"))).line).toMatch(/^notifications failed: Error \(42P01\)\n/);
  // As Drizzle throws it, and a tool.
  const query = Object.assign(new Error("Failed query: insert into lead\nparams: Anna Testowa", { cause: Object.assign(new Error("x"), { code: "23505" }) }), { name: "DrizzleQueryError" });
  expect((await left(query)).line).toMatch(/^notifications failed: DrizzleQueryError \(23505\)\n/);
  expect((await left(Object.assign(new Error("x"), { tool: "ffprobe", code: null, signal: "SIGKILL", stderr: "Anna" }))).line).toMatch(/^notifications failed: Error \(ffprobe, ended by SIGKILL\)\n/);
  expect((await left("a plain string")).line).toBe("notifications failed: unknown");
});

it("leaves no personal data and no tokens, wherever the error carries them", async () => {
  const secrets = ["Anna Testowa", "anna@klient.example", "600100200", "EAAGm0PX4ZCpsBAK", "sk-or-v1-abc"];
  const [name, email, phone, meta, key] = secrets;
  const read = `Key (email)=(${email}) already exists.\n    at home: ${name}, ${phone}\n    at https://graph.example/me?access_token=${meta}`;
  const changed = new Error(read);
  // The stack still holds the first message.
  changed.message = "changed";
  class Named extends Error {}
  const errors: unknown[] = [
    Object.assign(new Error(read, { cause: Object.assign(new Error(key), { code: key }) }), { detail: name, params: secrets, headers: { authorization: key } }),
    changed,
    Object.assign(new Error("x"), { code: meta }),
    Object.assign(new Error("x"), { code: key }),
    Object.assign(new Named("x"), { name: `${name} ${email}` }),
    { name: email, message: phone, stack: `${key}\n    at ${name}` },
    new AggregateError([new Error(phone)], read),
  ];
  for (const error of errors) {
    const { all } = await left(error);
    for (const secret of secrets) expect(all).not.toContain(secret);
  }
});
