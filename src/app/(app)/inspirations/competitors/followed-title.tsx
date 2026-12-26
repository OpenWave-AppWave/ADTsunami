"use client";

import { type ReactNode, useEffect } from "react";
import { focusOn } from "../browser";

const TITLE = "followed-title";
let stopped = false;
/** The next opening of the list comes from a company's page that is no more. */
export const cameFromStopping = () => void (stopped = true);

/** The heading of the followed companies; it takes the focus from the button that let one go. */
export function FollowedTitle({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (stopped) focusOn(TITLE);
    stopped = false;
  }, []);
  return (
    <h2 id={TITLE} tabIndex={-1} className="text-base font-medium tabular-nums outline-none">
      {children}
    </h2>
  );
}
