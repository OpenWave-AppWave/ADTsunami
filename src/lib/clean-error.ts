import { toolFailure } from "@/lib/media-files";

/** An error's code as Node and Postgres write theirs; anything else could be something that was read. */
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code) ? code : null;
};

/**
 * An error without anything that was read, for the log and for pg-boss: a message, a property or a cause may quote a row
 * ("Key (email)=(…)") or an answer that is no JSON. Only the kind of error, its code and the places in our code stay.
 */
export function cleanError(error: unknown): Error {
  const { name = "unknown", cause, stack } = (error ?? {}) as { name?: string; cause?: unknown; stack?: string };
  const message = error instanceof Error ? error.message : "";
  // `withoutQueryValues` left the database's code only in its message, and wrote that message itself.
  const query = /^database query failed \((\w+)\)$/.exec(message)?.[1];
  const known = query ?? toolFailure(error) ?? codeOf(error) ?? codeOf(cause);
  const kind = /^[A-Za-z]{1,40}$/.test(name) ? name : "unknown";
  const kept = new Error(known ? `${kind} (${known})` : kind);
  // A frame ends with its place in a file: text that was read and only starts like one is left out.
  kept.stack = [kept.message, ...(stack ?? "").replace(message, "").split("\n").filter((line) => /^ {4}at .*(:\d+:\d+\)?|\((<anonymous>|index \d+)\))$/.test(line))].join("\n");
  return kept;
}
