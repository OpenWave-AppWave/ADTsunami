import type { ReactNode } from "react";

/** Re-mounts on every navigation, so each page settles in with the same short glide. */
export default function AppTemplate({ children }: { children: ReactNode }) {
  return <div className="animate-enter">{children}</div>;
}
