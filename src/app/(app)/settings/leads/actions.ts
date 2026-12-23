"use server";

import { getLocale, getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { saveChangeNotifications } from "@/lib/ad-changes";
import { saveScoreRules } from "@/lib/ad-scores";
import { withoutQueryValues } from "@/lib/db";
import { saveReportSettings } from "@/lib/digest";
import { removeSlack, saveAlertSettings, saveRouting, saveSlack, sendSlackTest } from "@/lib/lead-alerts";
import { isLocale } from "@/lib/locale";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";
import { stillSignedIn } from "@/lib/team";

const invalid = { ok: false, error: "invalid" } as const;
const refresh = () => revalidatePath("/settings/leads");

/** Round-robin on/off and the members in the rotation. */
export async function saveRoutingAction(enabled: boolean, memberIds: string[]) {
  const { user } = await requireMember();
  const parsed = z.object({ enabled: z.boolean(), memberIds: z.array(z.string().max(100)).max(500) }).safeParse({ enabled, memberIds });
  if (!parsed.success) return invalid;
  const result = await withoutQueryValues(saveRouting(user.id, parsed.data));
  if (result.ok) refresh();
  return result;
}

/** Minutes to the first contact before the SLA alert, contact details in alerts, minutes before a meeting to remind. */
export async function saveAlertSettingsAction(slaMinutes: number, includeContact: boolean, meetingReminderMinutes: number) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(saveAlertSettings(user.id, { slaMinutes, includeContact, meetingReminderMinutes }));
  if (result.ok) refresh();
  return result;
}

/** Stores the Slack webhook (validated, encrypted); alerts to Slack use the language the member uses now. */
export async function saveSlackAction(url: string, ownPassword: string) {
  await requireMember();
  if (typeof url !== "string" || url.length > 500) return { ok: false, error: "slack_url_invalid" } as const;
  const locale = await getLocale();
  const result = await withOwnPassword(ownPassword, (by, allowed) => saveSlack(by.id, url, isLocale(locale) ? locale : "pl", allowed));
  if (result.ok) refresh();
  return result;
}

export async function removeSlackAction() {
  const { user, session } = await requireMember();
  const result = await withoutQueryValues(removeSlack(user.id, (tx) => stillSignedIn(tx, user.id, session.id)));
  refresh();
  return result;
}

/** Posts a test message to the saved webhook (waits on Slack: called through `runLong`). */
export async function sendSlackTestAction() {
  const { user } = await requireMember();
  if (!allow(`slack-test:${user.id}`, 5, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const t = await getTranslations("notifications.lead");
  return withoutQueryValues(sendSlackTest(t("slackTest")));
}

/** The team time zone of digests and the weekly Slack summary on or off (feature 010). */
export async function saveReportSettingsAction(timeZone: string, slackWeekly: boolean) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(saveReportSettings(user.id, { timeZone, slackWeekly }));
  if (result.ok) refresh();
  return result;
}

/** Email and Slack about changes to campaigns on or off (feature 014). */
export async function saveChangeNotificationsAction(enabled: boolean) {
  const { user } = await requireMember();
  if (typeof enabled !== "boolean") return invalid;
  const result = await withoutQueryValues(saveChangeNotifications(user.id, enabled));
  if (result.ok) refresh();
  return result;
}

/** Winner, loser and fatigue rules (feature 012); every account is scored again at the worker's next tick. */
export async function saveScoreRulesAction(input: unknown) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(saveScoreRules(user.id, input));
  if (result.ok) refresh();
  return result;
}
