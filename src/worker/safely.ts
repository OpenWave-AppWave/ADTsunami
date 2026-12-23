/**
 * pg-boss keeps the error of a failed job in its own tables for a week, with its message, properties and cause. Any of
 * them may quote what the job read: a row ("Key (email)=(…)"), an answer that is no JSON. So only the kind of error, its
 * code and the places in our code are kept.
 */
export const safely =
  <A extends unknown[], R>(handler: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    try {
      return await handler(...args);
    } catch (error) {
      const { name = "unknown", code, stack } = (error ?? {}) as { name?: string; code?: unknown; stack?: string };
      const message = error instanceof Error ? error.message : "";
      // `withoutQueryValues` left the database's code only in its message, and wrote that message itself.
      const query = /^database query failed \((\w+)\)$/.exec(message)?.[1];
      const known = query ?? (typeof code === "string" && /^\w{1,40}$/.test(code) ? code : null);
      const kept = new Error(known ? `${name} (${known})` : name);
      kept.stack = [kept.message, ...(stack ?? "").replace(message, "").split("\n").filter((line) => /^ {4}at /.test(line))].join("\n");
      throw kept;
    }
  };
