"use client";

import { type ReactNode, useEffect, useState } from "react";
import { ChangeControls, type ChangeControlsProps } from "./change-controls";

type Live = Pick<ChangeControlsProps, "name" | "status" | "budget">;

/** What Meta answered; null until then. */
function useAnswer<T>(live: Promise<T> | undefined) {
  const [now, setNow] = useState<T | null>(null);
  useEffect(() => {
    let stale = false;
    live?.then(
      (found) => !stale && setNow(found),
      // The page itself says that it could not be read.
      () => {},
    );
    return () => {
      stale = true;
    };
  }, [live]);
  return now;
}

/** The controls with what is stored until Meta has answered. They stay the same ones then, so a dialog opened meanwhile stays open. */
export function LiveControls({ live, ...stored }: ChangeControlsProps & { live: Promise<Live | null> | undefined }) {
  return <ChangeControls {...stored} {...useAnswer(live)} />;
}

/** What is offered only for a campaign that is there: gone once Meta says that it was archived or deleted since the last sync. */
export function UnlessRemoved({ removed, children }: { removed: Promise<boolean> | undefined; children: ReactNode }) {
  return useAnswer(removed) ? null : children;
}
