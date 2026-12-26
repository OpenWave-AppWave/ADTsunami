"use client";

import { useEffect } from "react";
import { focusOn } from "../browser";

let stopped = false;
/** The next opening of the list comes from a company's page that is no more. */
export const cameFromStopping = () => void (stopped = true);

/** Takes the focus from the button that let a company go to the heading of the others, or the start of the page. */
export function AfterStopping({ heading }: { heading: string }) {
  useEffect(() => {
    if (stopped) focusOn(heading);
    stopped = false;
  }, [heading]);
  return null;
}
