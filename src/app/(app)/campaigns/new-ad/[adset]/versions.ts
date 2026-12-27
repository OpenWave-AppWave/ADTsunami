/** The texts to go through one after another: the AI's, each once, then the member's own, put aside for one of them. */
export const versionsOf = (written: string[], own: string[]): string[] => [...new Set([...written, ...own].map((text) => text.trim()).filter(Boolean))];

/** The one after `current`; the first when that is none of them, or the last. */
export const nextOf = <T>(all: T[], current: T): T | undefined => all[(all.indexOf(current) + 1) % all.length];
