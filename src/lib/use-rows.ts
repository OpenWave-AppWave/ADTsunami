"use client";

import { startTransition, useEffect, useState, useSyncExternalStore } from "react";

// More than a screen shows.
const FIRST = 20;
const never = () => () => {};

/**
 * The rows of a long list to draw now. A page that comes from the server starts with the first ones and gets the rest
 * right after it answers to a touch: all at once a phone needs seconds for 50 rows of switches, menus and figures, and
 * nothing on the page works until then. Opened from another page the list is whole at once, or "Back" would land above
 * the row the member left.
 */
export function useRows<T>(rows: T[]): T[] {
  const opened = useSyncExternalStore(never, () => true, () => false);
  const [all, setAll] = useState(opened || rows.length <= FIRST);
  useEffect(() => startTransition(() => setAll(true)), []);
  return all ? rows : rows.slice(0, FIRST);
}
