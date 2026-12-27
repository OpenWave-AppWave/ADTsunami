/** The texts to go through one after another: the AI's, each once, then the member's own, which was in the field before. */
export function versionsOf(written: string[], own: string | null): string[] {
  const all = [...written, ...(own === null ? [] : [own])].map((text) => text.trim()).filter(Boolean);
  return [...new Set(all)];
}

/** The one after `current`; the first when that is none of them, or the last. */
export const nextOf = <T>(all: T[], current: T): T | undefined => all[(all.indexOf(current) + 1) % all.length];
