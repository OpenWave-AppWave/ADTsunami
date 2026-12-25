import type { getFormatter } from "next-intl/server";
import type { ReportState } from "@/db/schema";
import { PERIODS } from "@/lib/ad-analysis";
import { syncWindow } from "@/lib/ads-sync";
import type { Period, StatsScopes } from "@/lib/stats";

export const STATE_TONE = { draft: "neutral", waiting: "info", making: "info", ready: "success", failed: "danger", expired: "neutral" } as const satisfies Record<ReportState, string>;

type Format = Awaited<ReturnType<typeof getFormatter>>;
export const rangeOf = (format: Format, { since, until }: Period) => format.dateTimeRange(new Date(`${since}T12:00:00Z`), new Date(`${until}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });

/** What the form of a report chooses from. */
export const formOptions = (accounts: StatsScopes["accounts"]) => ({ accounts: accounts.map(({ id, name }) => ({ id, name })), periods: [...PERIODS], today: Object.fromEntries(accounts.map((a) => [a.id, syncWindow(a.timeZone).until])) });
