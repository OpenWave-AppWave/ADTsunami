"use client";

import { useSyncExternalStore } from "react";

const CHANGED = "cookie-changed";
const subscribe = (notify: () => void) => {
  window.addEventListener(CHANGED, notify);
  return () => window.removeEventListener(CHANGED, notify);
};
const read = (name: string) => document.cookie.split("; ").find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

/** Keeps a choice for a year, as the sidebar's; the server reads the same cookie, so the next first render has it. */
export function setCookie(name: string, value: string) {
  document.cookie = `${name}=${value}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new Event(CHANGED));
}

/** A cookie as it is now; `initial`: what the server read, for the first render. */
export const useCookie = (name: string, initial: string | undefined) => useSyncExternalStore(subscribe, () => read(name), () => initial);
