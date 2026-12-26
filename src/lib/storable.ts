import { z } from "zod";

/** Text from outside (Meta, Zernio, an AI) as Postgres can store it: no NUL, well-formed UTF-16, at most `max` characters. A single emoji on the limit goes whole; a joined one (a family, a flag) may lose a part. */
export const toStorable = (value: string, max = 200) =>
  value
    .replace(/\0/g, "")
    .slice(0, max)
    .replace(/[\ud800-\udbff]$/, "")
    .toWellFormed();

/** A provider's error code, which goes into the database, the log and onto pages: one that is no plain word counts as none. */
export const providerCode = z.string().regex(/^[A-Za-z0-9_]{1,80}$/).optional().catch(undefined);
