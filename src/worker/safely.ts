import { cleanError } from "@/lib/clean-error";

/**
 * pg-boss keeps the error of a failed job in its own tables for a week, with its message, properties and cause, so it gets
 * a cleaned one. The same goes to the log, where the operator looks first.
 */
export const safely =
  <A extends unknown[], R>(handler: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    try {
      return await handler(...args);
    } catch (error) {
      const kept = cleanError(error);
      // pg-boss hands every handler its jobs; a queue's name is ours.
      const queue = (args[0] as { name?: string }[] | undefined)?.[0]?.name;
      console.error(`${queue ?? "a job"} failed: ${kept.stack}`);
      throw kept;
    }
  };
