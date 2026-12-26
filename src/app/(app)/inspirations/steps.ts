/** So many cards a list draws at a time. */
export const STEP = 50;

/** How many ads the address asks for (`?show=`), in steps. */
export const shownOf = (value: unknown) => (typeof value === "string" && /^\d{1,5}$/.test(value) ? Math.max(1, Math.ceil(Number(value) / STEP)) * STEP : STEP);
