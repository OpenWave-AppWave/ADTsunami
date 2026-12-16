import {
  refreshConnectionAction,
  removeWebhookAction,
  removeZernioKeyAction,
  saveNativeConnectionAction,
  saveSmtpAction,
  saveZernioKeyAction,
  sendSmtpTestAction,
  sendWebhookTestAction,
  setUpWebhookAction,
  startZernioConnectAction,
} from "@/app/(app)/integrations/actions";

/**
 * Server Actions that wait on the network (SMTP, Meta, Zernio). The browser calls them through
 * `/api/run/<name>` (`runLong`), because Next.js runs Server Actions one at a time per tab: a 20-second test would
 * hold up every other click. Each still starts with `requireMember()` and validates its input.
 */
export const LONG_ACTIONS = {
  saveSmtp: saveSmtpAction,
  sendSmtpTest: sendSmtpTestAction,
  saveNativeConnection: saveNativeConnectionAction,
  saveZernioKey: saveZernioKeyAction,
  removeZernioKey: removeZernioKeyAction,
  startZernioConnect: startZernioConnectAction,
  refreshConnection: refreshConnectionAction,
  setUpWebhook: setUpWebhookAction,
  sendWebhookTest: sendWebhookTestAction,
  removeWebhook: removeWebhookAction,
};
export type LongActions = typeof LONG_ACTIONS;
