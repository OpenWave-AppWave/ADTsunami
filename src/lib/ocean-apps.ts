import type { PeerApp } from "@/db/schema";

/** The other Ocean apps by name; the same in every language. */
export const APP_NAMES: Record<PeerApp, string> = { hydrophone: "Hydrophone", mailocean: "MailOcean" };
