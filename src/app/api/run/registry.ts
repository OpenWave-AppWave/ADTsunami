import {
  connectAppAction, readStagesAction,
  disconnectAppAction,
  refreshConnectionAction,
  removeWebhookAction,
  removeZernioKeyAction,
  saveNativeConnectionAction,
  clearSmtpAction,
  saveSmtpAction,
  saveZernioKeyAction,
  sendSmtpTestAction,
  sendWebhookTestAction,
  testAppConnectionAction,
  setUpWebhookAction,
  startZernioConnectAction,
  saveRunwareKeyAction,
  saveOpenRouterKeyAction,
  testOpenRouterKeyAction,
} from "@/app/(app)/integrations/actions";
import {
  continuePublishAction,
  deletePublishedAction,
  generateCopyAction,
  publishAction,
  publishPreviewAction,
  publishSummaryAction,
  publishTargetsAction,
  startImagesAction,
} from "@/app/(app)/generator/actions";
import { previewEnrolmentAction, previewSendAction } from "@/app/(app)/leads/actions";
import { refreshAdPreviewAction } from "@/app/(app)/ads/actions";
import { applyAdChangeAction, previewAdChangeAction } from "@/app/(app)/campaigns/actions";
import { applyBulkPauseAction, previewBulkPauseAction } from "@/app/(app)/accounts/actions";
import {
  applyRecommendationAction,
  auditOfferAction,
  createBuildAction,
  previewBuildPublishAction,
  publishBuildAction,
  recomputePlanAction,
} from "@/app/(app)/manager/actions";
import { sendSlackTestAction } from "@/app/(app)/settings/leads/actions";

/**
 * Server Actions that wait on the network (SMTP, Meta, Zernio, Runware, OpenRouter, Slack, the other Ocean apps, the AI manager). The browser calls them through
 * `/api/run/<name>` (`runLong`), because Next.js runs Server Actions one at a time per tab: a 20-second test would
 * hold up every other click. Each still starts with `requireMember()` and validates its input.
 */
export const LONG_ACTIONS = {
  previewSend: previewSendAction,
  previewEnrolment: previewEnrolmentAction,
  readStages: readStagesAction,
  connectApp: connectAppAction,
  testAppConnection: testAppConnectionAction,
  disconnectApp: disconnectAppAction,
  clearSmtp: clearSmtpAction,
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
  saveRunwareKey: saveRunwareKeyAction,
  saveOpenRouterKey: saveOpenRouterKeyAction,
  testOpenRouterKey: testOpenRouterKeyAction,
  generateCopy: generateCopyAction,
  startImages: startImagesAction,
  refreshAdPreview: refreshAdPreviewAction,
  sendSlackTest: sendSlackTestAction,
  previewAdChange: previewAdChangeAction,
  applyAdChange: applyAdChangeAction,
  previewBulkPause: previewBulkPauseAction,
  applyBulkPause: applyBulkPauseAction,
  publishTargets: publishTargetsAction,
  publishPreview: publishPreviewAction,
  publishSummary: publishSummaryAction,
  publish: publishAction,
  continuePublish: continuePublishAction,
  deletePublished: deletePublishedAction,
  recomputePlan: recomputePlanAction,
  applyRecommendation: applyRecommendationAction,
  auditOffer: auditOfferAction,
  createBuild: createBuildAction,
  previewBuildPublish: previewBuildPublishAction,
  publishBuild: publishBuildAction,
};
export type LongActions = typeof LONG_ACTIONS;
