"use client";

import { ErrorState } from "@/components/error-state";

/**
 * A signed-in page that failed: the shell stays (navigation still works), the page says it in one line, offers the
 * retry and shows the digest a report can name. Server errors arrive with a digest and no details.
 */
export default function AppError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : undefined;
  return <ErrorState digest={digest} retry={retry} />;
}
