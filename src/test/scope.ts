import { breakdown, type Level, type Period, type Scope, scopeFigures, scopePeriod, trend } from "@/lib/stats";

/** The figures of a scope's period, their changes and notes, as the pages read them in one go. */
export const figuresOf = async (scope: Scope, period: Period, { now, ...options }: { now?: Date; organic?: boolean; waits?: boolean; before?: boolean } = {}) => scopeFigures(await scopePeriod(scope, period, now), options);
export const totalsOf = async (scope: Scope, period: Period, organic = false) => (await figuresOf(scope, period, { organic, waits: true })).figures;
export const rowsOf = async (level: Level, scope: Scope, period: Period) => breakdown(level, await figuresOf(scope, period));
export const trendOf = async (scope: Scope, period: Period) => trend(await scopePeriod(scope, period));
