/** Text from outside (Meta, Zernio) as Postgres can store it: no NUL, well-formed UTF-16, at most `max` characters. */
export const toStorable = (value: string, max = 200) => value.replace(/\0/g, "").slice(0, max).toWellFormed();
