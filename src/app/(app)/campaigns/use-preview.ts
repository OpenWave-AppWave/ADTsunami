import { useEffect, useState } from "react";
import type { LongActions } from "@/app/api/run/registry";
import type { AdObject } from "@/db/schema";
import { runLong } from "@/lib/run-long";

type Preview = "previewCopy" | "previewRemove";

/** What a dialog shows before its confirmation, read live when it opens (null until then); `again` reads it anew, with a new key. */
export function usePreview<K extends Preview>(name: K, type: AdObject, id: string) {
  const [result, setResult] = useState<Awaited<ReturnType<LongActions[K]>> | null>(null);
  const [run, setRun] = useState(0);
  useEffect(() => {
    let stale = false;
    void runLong<Preview>(name, type, id).then((r) => {
      if (!stale) setResult(r as Awaited<ReturnType<LongActions[K]>>);
    });
    return () => {
      stale = true;
    };
  }, [name, type, id, run]);
  const again = () => {
    setResult(null);
    setRun((n) => n + 1);
  };
  return [result, again] as const;
}

/** Nobody knows whether the server did it: the same key is sent again, so it cannot happen twice. */
export const unanswered = (error: string) => error === "network" || error.startsWith("http_");
