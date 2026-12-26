"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";
import { ZERNIO_MODES } from "@/db/schema";
import { removeRunwareKey, saveRunwareKey, setRunwareBudget } from "@/lib/ad-generator/service";
import { retryPages } from "@/lib/ad-library";
import { relistNow } from "@/lib/ads-sync";
import {
  ACCESS_TOKEN,
  APP_ID,
  APP_SECRET,
  CONNECT_COOKIE,
  reconcileZernioConnects,
  removeConnection,
  saveNativeConnection,
  sealState,
  startZernioConnect,
  ZERNIO_KEY,
} from "@/lib/connections";
import { createKey, type KeyInput, revokeKey } from "@/lib/connect/keys";
import { connect, createCode, disconnect, testConnection } from "@/lib/connect/connections";
import { readStages, saveStages, type StageMap } from "@/lib/connect/status";
import { decodeTokens } from "@/lib/connect/tokens";
import { withoutQueryValues } from "@/lib/db";
import { HOSTNAME } from "@/lib/net-guard";
import { withOwnPassword } from "@/lib/own-password";
import { allow } from "@/lib/rate-limit";
import { revokeGrant } from "@/lib/oauth-grants";
import { removeOpenRouterKey, saveOpenRouterKey, setOpenRouterBudget, setOpenRouterModels, testOpenRouterKey } from "@/lib/recordings";
import { removeReportLogo, setReportColor } from "@/lib/report-brand";
import { requireMember } from "@/lib/session";
import { clearSmtp, confirmSmtp, saveSmtp, sendSystemMail } from "@/lib/system-mail";
import { stillSignedIn } from "@/lib/team";
import { removeKeyWithWebhook, removeWebhook, saveKeyWithWebhook, sendTestEvent, setUpWebhook, widenWebhook } from "@/lib/zernio-webhooks";

// Header-safe one-line text: no control characters (CR/LF would split mail headers).
const line = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const smtpInput = z.object({
  host: z.string().trim().toLowerCase().max(253).regex(HOSTNAME),
  // 465 or 587: the connection guard refuses other ports (and private addresses) when it logs in.
  port: z.coerce.number().int().min(1).max(65535),
  username: line(254),
  password: z.string().max(500).regex(/^[^\p{Cc}]*$/u),
  fromEmail: z.email().max(254),
  fromName: line(100),
});
export type SmtpInput = z.input<typeof smtpInput>;

/** Makes an API key; the answer is the only place the key itself appears. */
export async function createApiKeyAction(input: KeyInput, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`api-key:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => createKey(by.id, by.sessionId, input, allowed));
  revalidatePath("/integrations");
  return result;
}

export async function revokeApiKeyAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeKey(user.id, id));
  revalidatePath("/integrations");
  return result;
}

/** Ends an AI assistant's sign-in; it stops working at once. */
export async function disconnectAssistantAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(revokeGrant(user.id, id));
  revalidatePath("/integrations");
  return result;
}

/** A one-time code for another Ocean app; the answer is the only place the code itself appears. */
export async function createConnectionCodeAction(app: string, address: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-code:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withOwnPassword(ownPassword, (by, allowed) => createCode(by.id, by.sessionId, app, z.string().max(300).catch("").parse(address), allowed));
}

/** Connects with the address and code another Ocean app gave; waits for it. */
export async function connectAppAction(app: string, address: string, code: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-connect:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ app: z.string(), address: z.string().max(300), code: z.string().max(300) }).safeParse({ app, address, code });
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withOwnPassword(ownPassword, (by, allowed) => connect(by.id, by.sessionId, parsed.data.app, parsed.data.address, parsed.data.code, allowed));
  revalidatePath("/integrations");
  return result;
}

export async function testAppConnectionAction(id: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-connect:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(testConnection(id));
  revalidatePath("/integrations");
  return result;
}

export async function disconnectAppAction(id: string) {
  const { user } = await requireMember();
  const result = await withoutQueryValues(disconnect(user.id, id));
  revalidatePath("/integrations");
  return result;
}

export async function readStagesAction(connectionId: string) {
  const { user } = await requireMember();
  if (!allow(`ocean-connect:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(readStages(connectionId));
}

export async function saveStagesAction(connectionId: string, stages: StageMap) {
  const { user } = await requireMember();
  return withoutQueryValues(saveStages(user.id, connectionId, stages));
}

/** Shows a member what the tokens in a text from an AI client stand for. */
export async function decodeTokensAction(text: string) {
  const { user } = await requireMember();
  if (!allow(`decode:${user.id}`, 30, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().max(20_000).safeParse(text);
  if (!parsed.success) return { ok: false, error: "text_too_long" } as const;
  return { ok: true, ...(await withoutQueryValues(decodeTokens(parsed.data))) } as const;
}

/** Logs in to the SMTP server for system mail (password reset links, invites) before saving it. */
export async function saveSmtpAction(input: SmtpInput, ownPassword: string) {
  const { user, session } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const own = z.string().max(1024).safeParse(ownPassword);
  if (!own.success) return { ok: false, error: "wrong_password" } as const;
  const parsed = smtpInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "smtp_invalid", field: String(parsed.error.issues[0]?.path[0] ?? "") } as const;
  const result = await withoutQueryValues(saveSmtp(parsed.data, { id: user.id, sessionId: session.id }, own.data));
  revalidatePath("/", "layout");
  return result;
}

/** Answers for a server whose member lost access or changed their password: mail goes out through it again. */
export async function confirmSmtpAction(ownPassword: string, seen: string) {
  const { user, session } = await requireMember();
  const parsed = z.object({ ownPassword: z.string().max(1024), seen: z.string().max(40) }).safeParse({ ownPassword, seen });
  if (!parsed.success) return { ok: false, error: "wrong_password" } as const;
  const result = await withoutQueryValues(confirmSmtp({ id: user.id, sessionId: session.id }, parsed.data.ownPassword, parsed.data.seen));
  revalidatePath("/", "layout");
  return result;
}

/** Waits on the network: the team is told through the server that goes. */
export async function clearSmtpAction() {
  const { user, session } = await requireMember();
  const result = await withoutQueryValues(clearSmtp(user.id, (tx) => stillSignedIn(tx, user.id, session.id)));
  revalidatePath("/", "layout");
  return result;
}

/** Sends a short test message to the signed-in member through the saved server. */
export async function sendSmtpTestAction() {
  const { user } = await requireMember();
  if (!allow(`mail-test:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const t = await getTranslations("integrations.smtp.test");
  const failure = await withoutQueryValues(sendSystemMail({ to: user.email, subject: t("subject"), text: t("body"), html: { preheader: t("body"), heading: t("heading"), paragraphs: [t("body")], footer: t("footer") } }));
  return failure ? ({ ok: false, error: failure } as const) : ({ ok: true, to: user.email } as const);
}

// ---- Meta connections (feature 002)

const nativeInput = z.object({
  appId: z.string().trim().regex(APP_ID),
  // Empty keeps the stored value (same app id only, checked in saveNativeConnection).
  appSecret: z.string().trim().regex(APP_SECRET).or(z.literal("")),
  token: z.string().trim().regex(ACCESS_TOKEN).or(z.literal("")),
});
const NATIVE_FIELD_ERRORS: Record<string, string> = { appId: "invalid_app_id", appSecret: "invalid_app_secret", token: "invalid_token" };

/** Checks the app and token with Meta, then saves the native connection and lists its ad accounts. */
export async function saveNativeConnectionAction(input: z.input<typeof nativeInput>, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = nativeInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: NATIVE_FIELD_ERRORS[String(parsed.error.issues[0]?.path[0])] ?? "invalid_token" } as const;
  const result = await withOwnPassword(ownPassword, (by) => saveNativeConnection(parsed.data, by));
  revalidatePath("/", "layout");
  return result;
}

export async function removeConnectionAction(connectionId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(connectionId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(removeConnection(id.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

/**
 * Checks the Zernio key (read-write, ads allowed, this deployment's profile), saves it and sets the webhook up.
 * `webhook` is "set_up" or the error code of the setup; the key is saved either way.
 */
export async function saveZernioKeyAction(key: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().trim().regex(ZERNIO_KEY).safeParse(key);
  if (!parsed.success) return { ok: false, error: "zernio_key_refused" } as const;
  const result = await withOwnPassword(ownPassword, (by) => saveKeyWithWebhook(parsed.data, by));
  // What the former key could not read is read with this one.
  if (result.ok) await withoutQueryValues(retryPages());
  revalidatePath("/", "layout");
  return result;
}

/** Deletes the webhook at Zernio (best effort), then the key. */
export async function removeZernioKeyAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(removeKeyWithWebhook(user.id));
  revalidatePath("/", "layout");
  return result;
}

/** Creates, adopts or repairs this deployment's webhook at Zernio. */
export async function setUpWebhookAction() {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(setUpWebhook(user.id));
  revalidatePath("/integrations");
  return result;
}

/** Asks Zernio for one signed test delivery to this deployment. */
export async function sendWebhookTestAction() {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(sendTestEvent());
  revalidatePath("/integrations");
  return result;
}

/** Deletes the webhook at Zernio (best effort) and forgets it; the hourly sync keeps running. */
export async function removeWebhookAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(removeWebhook(user.id));
  revalidatePath("/integrations");
  return result;
}

// ---- Runware (feature 006)

const budget = z.number().min(0).max(10_000);

/** Checks the Runware key with Runware, then saves it with the monthly budget (USD). */
export async function saveRunwareKeyAction(key: string, budgetUsd: number, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.object({ key: z.string().trim().min(8).max(500).regex(/^[^\s\p{Cc}]+$/u), budgetUsd: budget }).safeParse({ key, budgetUsd });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.path[0] === "key" ? "runware_key_refused" : "invalid" } as const;
  const result = await withOwnPassword(ownPassword, (by) => saveRunwareKey(parsed.data.key, parsed.data.budgetUsd, by));
  revalidatePath("/", "layout");
  return result;
}

/** Changes the monthly budget; 0 stops new generations. */
export async function setRunwareBudgetAction(budgetUsd: number) {
  const { user } = await requireMember();
  const parsed = budget.safeParse(budgetUsd);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(setRunwareBudget(parsed.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

export async function removeRunwareKeyAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(removeRunwareKey(user.id));
  revalidatePath("/", "layout");
  return result;
}

// ---- OpenRouter (feature 018: call recordings)

/** Checks the OpenRouter key with OpenRouter, then saves it encrypted. */
export async function saveOpenRouterKeyAction(key: string, ownPassword: string) {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = z.string().trim().min(8).max(500).regex(/^[^\s\p{Cc}]+$/u).safeParse(key);
  if (!parsed.success) return { ok: false, error: "openrouter_key_refused" } as const;
  const result = await withOwnPassword(ownPassword, (by) => saveOpenRouterKey(parsed.data, by));
  revalidatePath("/", "layout");
  return result;
}

/** Asks OpenRouter whether the saved key works and how much of its limit it has used. */
export async function testOpenRouterKeyAction() {
  const { user } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  return withoutQueryValues(testOpenRouterKey());
}

export async function setOpenRouterModelsAction(sttModel: string, llmModel: string) {
  const { user } = await requireMember();
  const parsed = z.object({ sttModel: z.string().trim().max(100), llmModel: z.string().trim().max(100) }).safeParse({ sttModel, llmModel });
  if (!parsed.success) return { ok: false, error: "invalid_model" } as const;
  const result = await withoutQueryValues(setOpenRouterModels(parsed.data.sttModel, parsed.data.llmModel, user.id));
  revalidatePath("/", "layout");
  return result;
}

/** The monthly AI budget for OpenRouter (feature 019, USD); 0 stops AI text through OpenRouter. */
export async function setOpenRouterBudgetAction(budgetUsd: number) {
  const { user } = await requireMember();
  const parsed = budget.safeParse(budgetUsd);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  const result = await withoutQueryValues(setOpenRouterBudget(parsed.data, user.id));
  revalidatePath("/", "layout");
  return result;
}

export async function removeOpenRouterKeyAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(removeOpenRouterKey(user.id));
  revalidatePath("/", "layout");
  return result;
}

// ---- PDF reports (feature 028)

export async function removeReportLogoAction() {
  const { user } = await requireMember();
  const result = await withoutQueryValues(removeReportLogo(user.id));
  revalidatePath("/integrations");
  return result;
}

/** The colour of reports as `#rrggbb`; an empty one brings back the reports' own. */
export async function setReportColorAction(color: string) {
  const { user } = await requireMember();
  const parsed = z.string().trim().toLowerCase().regex(/^(#?[0-9a-f]{6})?$/).safeParse(color);
  if (!parsed.success) return { ok: false, error: "color_invalid" } as const;
  const result = await withoutQueryValues(setReportColor(user.id, parsed.data ? `#${parsed.data.replace("#", "")}` : null));
  revalidatePath("/integrations");
  return result;
}

const connectInput = z.object({ mode: z.enum(ZERNIO_MODES), connectionId: z.uuid().optional() });

/**
 * Starts Zernio's hosted Meta login (business or personal, or a reconnect of one connection); the browser keeps the
 * sealed state for the return (10 minutes). A login on a new Zernio profile widens the webhook to it first.
 */
export async function startZernioConnectAction(mode: unknown = "business", connectionId?: unknown) {
  const { user, session } = await requireMember();
  const input = connectInput.safeParse({ mode, connectionId });
  if (!input.success) return { ok: false, error: "invalid" } as const;
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(startZernioConnect(user.id, input.data, {}, (tx) => stillSignedIn(tx, user.id, session.id)));
  if (!result.ok) return result;
  if (result.profileCreated) {
    const widened = await withoutQueryValues(widenWebhook(user.id));
    if (!widened.ok) console.warn(`zernio webhook not widened: ${widened.error}`);
  }
  (await cookies()).set(CONNECT_COOKIE, sealState(result.state), {
    httpOnly: true,
    secure: new URL(process.env.BETTER_AUTH_URL ?? "http://localhost").protocol === "https:",
    sameSite: "lax",
    path: "/api/zernio",
    maxAge: 600,
  });
  return { ok: true, url: result.url } as const;
}

/** Lists a connection's ad accounts now; without an id, also picks up Zernio logins finished after their return. */
export async function refreshConnectionAction(connectionId?: string) {
  const { user, session } = await requireMember();
  if (!allow(`ads-save:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  if (connectionId === undefined) {
    const finished = await withoutQueryValues(reconcileZernioConnects({}, user.id, (tx) => stillSignedIn(tx, user.id, session.id)));
    revalidatePath("/", "layout");
    return { ok: true, finished } as const;
  }
  const id = z.uuid().safeParse(connectionId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const error = await withoutQueryValues(relistNow(id.data));
  revalidatePath("/", "layout");
  return error ? ({ ok: false, error } as const) : ({ ok: true, finished: 0 } as const);
}
