import { sql } from "drizzle-orm";
import { bigint, boolean, check, customType, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { Brief, CopyPackage } from "../lib/ad-generator/schema";
import type { Flow } from "../lib/ad-generator/steps";
import type { Flag } from "../lib/ad-generator/enforce";
import type { WritingParts } from "../lib/ad-generator/parts";
import type { Progress, PublishPlan } from "../lib/ad-publish-plan";
import type { AdCreative, AdStatus } from "../lib/ad-preview";
import { AD_BADGES, type AdBadge, type ScoreReason } from "../lib/ad-score-rules";
import type { LibraryContent, LibraryIdea } from "../lib/ad-library-rows";
import type { ChatAction, ChatModel } from "../lib/campaign-chat/view";
import type { Locale } from "../lib/locale";
import type { Proposed, Snapshot } from "../lib/manager/engine";
import type { Frozen } from "../lib/report/figures";
import { user } from "./auth-schema";

export * from "./auth-schema";
export * from "./oauth-schema";

export const invite = pgTable(
  "invite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    acceptedAt: timestamp("accepted_at"),
    revokedAt: timestamp("revoked_at"),
    revokedById: text("revoked_by_id").references(() => user.id),
  },
  // One open invite per email; expired open invites are revoked before a new one is created.
  (table) => [uniqueIndex("invite_open_email_idx").on(table.email).where(sql`accepted_at is null and revoked_at is null`)],
);

export const ACCOUNT_EVENT_TYPES = [
  "member_created",
  "invite_created",
  "invite_accepted",
  "invite_revoked",
  "integrations_to_check",
  "temporary_password_set",
  "member_deactivated",
  "api_key_created",
  "api_key_revoked",
  "assistant_connected",
  "assistant_disconnected",
  "app_connected",
  "app_disconnected",
  "member_reactivated",
  "password_reset_requested",
  "password_reset",
  "smtp_saved",
  "smtp_removed",
  "smtp_unconfirmed",
  "smtp_confirmed",
  "temporary_password_ended",
  "accounts_to_check",
  "meta_connection_saved",
  "meta_connection_removed",
  "ad_account_removed",
  "ad_account_restored",
  "meta_connection_broken",
  "zernio_key_saved",
  "zernio_key_removed",
  "zernio_webhook_set_up",
  "zernio_webhook_removed",
  "zernio_webhook_event",
  "ad_account_disabled",
  "runware_key_saved",
  "runware_budget_set",
  "runware_key_removed",
  "lead_routing_saved",
  "lead_alerts_saved",
  "slack_saved",
  "slack_removed",
  "alert_rule_created",
  "alert_rule_updated",
  "alert_rule_deleted",
  "team_reports_saved",
  "ad_scoring_saved",
  "ad_change_applied",
  "ad_change_failed",
  "change_notifications_saved",
  "password_changed",
  "openrouter_key_saved",
  "openrouter_key_removed",
  "openrouter_models_set",
  "openrouter_budget_set",
  "ai_text_set",
  "goal_set",
  "campaign_goal_set",
  "manager_rules_set",
  "autopilot_on",
  "autopilot_off",
  "autopilot_changed",
  "offer_saved",
  "offer_audited",
  "build_published",
  "report_logo_saved",
  "report_logo_removed",
  "report_color_set",
  "report_approved",
  "report_deleted",
  "library_page_followed",
  "library_page_unfollowed",
  "library_ad_saved",
  "library_ad_forgotten",
  "library_news_set",
] as const;
export type AccountEventType = (typeof ACCOUNT_EVENT_TYPES)[number];

/** A "forgot password" link: only the SHA-256 of the token is stored; one open link per member. */
export const passwordReset = pgTable(
  "password_reset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("password_reset_user_idx").on(table.userId)],
);

/** Append-only: a trigger in the migration rejects UPDATE, DELETE and TRUNCATE. */
export const accountEvent = pgTable(
  "account_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type", { enum: ACCOUNT_EVENT_TYPES }).notNull(),
    actorId: text("actor_id").references(() => user.id),
    targetUserId: text("target_user_id").references(() => user.id),
    inviteId: uuid("invite_id").references(() => invite.id),
    email: text("email"),
    // System mail events: server and sender; reset events: the visitor's address. Never a secret.
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("account_event_type_check", sql`${table.type} in (${sql.raw(ACCOUNT_EVENT_TYPES.map((t) => `'${t}'`).join(", "))})`),
    index("account_event_created_at_idx").on(table.createdAt),
  ],
);

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const SETTING_NAMES = [
  "system_smtp",
  "zernio",
  "deployment_id",
  "zernio_webhook",
  "leads_cursor_zernio",
  "leads_cursor_native",
  "runware",
  "lead_routing",
  "lead_alerts",
  "slack",
  "team_time_zone",
  "slack_summary",
  "ad_scoring",
  "change_notifications",
  "publish_pages",
  "openrouter",
  "ai_text",
  "manager_rules",
  "manager_autopilot_global",
  "report_brand",
  "worker_beat",
  "library_news",
] as const;

/**
 * Settings changed from the panel: `system_smtp` (system mail server, password encrypted), `zernio` (team API key,
 * encrypted, with its workspace and profile), `deployment_id` (random, generated once; names this deployment's Zernio profile),
 * `zernio_webhook` (this deployment's webhook at Zernio: id, address, encrypted signing secret, workspace),
 * `leads_cursor_zernio` / `leads_cursor_native` (lead polling: last poll and newest lead time seen, per form for native),
 * `runware` (team API key, encrypted, with the monthly generation budget in USD), `lead_routing` (round-robin: on/off,
 * members in the rotation, next slot), `lead_alerts` (contact details in alerts, minutes before a meeting), `slack`
 * (incoming webhook URL, encrypted, last 4 characters, message language), `team_time_zone` (when digests go out, feature 010),
 * `slack_summary` (weekly summary to Slack on/off and the last week sent), `ad_scoring` (winner, loser and fatigue
 * rules, feature 012), `change_notifications` (email and Slack about changes to campaigns on/off, feature 014),
 * `publish_pages` (per Facebook Page: the privacy policy and website addresses last used to publish, feature 015),
 * `openrouter` (team API key, encrypted, with the speech-to-text and summary model ids, feature 018, and the monthly AI
 * budget, feature 019), `ai_text` (the manager's AI provider and model), `manager_rules` (the plan's thresholds),
 * `manager_autopilot_global` (the team's autopilot switch, default on), `report_brand` (the colour and the logo, in base64,
 * of PDF reports, feature 028), `worker_beat` (no setting: its `updated_at` is the worker's last sign of life),
 * `library_news` (news of followed Pages to Slack on/off, and up to when the news went out, feature 031).
 */
export const appSetting = pgTable(
  "app_setting",
  {
    name: text("name", { enum: SETTING_NAMES }).primaryKey(),
    value: text("value").notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("app_setting_name_check", sql`${table.name} in (${inList(SETTING_NAMES)})`)],
);

// ---- Meta ad accounts (feature 002)

export const CONNECTION_KINDS = ["native", "zernio"] as const;
/** business: Facebook Login for Business (a business portfolio); personal: the ordinary Facebook login, ads permissions only. */
export const ZERNIO_MODES = ["business", "personal"] as const;
export type ZernioMode = (typeof ZERNIO_MODES)[number];
const CONNECTION_STATUSES = ["ok", "needs_reconnect"] as const;
/** One way into Meta: the team's own app (native, at most one) or a Meta login made through Zernio. */
export const metaConnection = pgTable(
  "meta_connection",
  {
    id: uuid("id").primaryKey(),
    kind: text("kind", { enum: CONNECTION_KINDS }).notNull(),
    status: text("status", { enum: CONNECTION_STATUSES }).notNull().default("ok"),
    // Error code shown to members while the connection needs attention.
    problem: text("problem"),
    label: text("label").notNull(),
    appId: text("app_id"),
    // Native: encryptSecret(JSON {appSecret, token}, "meta_connection:<id>:secret"); read only by connections.ts and ads-sync.ts.
    secret: text("secret"),
    secretLast4: text("secret_last4"),
    // Bumped on every credential change: a sync that loaded an older version never marks the connection broken.
    secretVersion: integer("secret_version").notNull().default(1),
    tokenExpiresAt: timestamp("token_expires_at"),
    zernioAccountId: text("zernio_account_id"),
    // Zernio: the profile holding this login (one Meta Ads login per Zernio profile) and its kind.
    zernioProfileId: text("zernio_profile_id"),
    zernioMode: text("zernio_mode", { enum: ZERNIO_MODES }),
    accountsListedAt: timestamp("accounts_listed_at"),
    listLockedUntil: timestamp("list_locked_until"),
    // Failed listings in a row and when the worker lists again after them.
    listFailures: integer("list_failures").notNull().default(0),
    listRetryAt: timestamp("list_retry_at"),
    waitUntil: timestamp("wait_until"),
    // Native only (feature 004): whether the token holds the lead permissions.
    leadScopesOk: boolean("lead_scopes_ok"),
    // The Pages leads are read from and whether the connection can read them. Native: its Pages; Zernio: the Pages its
    // tracked accounts' lead ads collect on (name "" when the login was not granted it, with one campaign using it).
    leadPages: jsonb("lead_pages").$type<{ id: string; name: string; readable: boolean; campaign?: string | null }[]>(),
    // Native only (feature 014): whether the token holds ads_management, so campaigns may be paused and budgets changed.
    canWrite: boolean("can_write"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("meta_connection_kind_check", sql`${table.kind} in (${inList(CONNECTION_KINDS)})`),
    check("meta_connection_status_check", sql`${table.status} in (${inList(CONNECTION_STATUSES)})`),
    uniqueIndex("meta_connection_one_native_idx").on(table.kind).where(sql`kind = 'native'`),
    uniqueIndex("meta_connection_zernio_account_idx").on(table.zernioAccountId).where(sql`zernio_account_id is not null`),
  ],
);

const ACCOUNT_ACCESS = ["ok", "no_access", "disconnected"] as const;

/** A Meta ad account, once per Meta id however many connections reach it. */
export const adAccount = pgTable(
  "ad_account",
  {
    // Meta account id without the act_ prefix.
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    status: integer("status").notNull(),
    disableReason: integer("disable_reason").notNull().default(0),
    currency: text("currency").notNull(),
    timeZone: text("time_zone").notNull(),
    // Meta's amount_spent in its currency offset units (restarts with the spend cap); null when the source has none.
    amountSpentMinor: bigint("amount_spent_minor", { mode: "bigint" }),
    // Meta's spend_cap in the same units; 0 = no cap, null when the source does not report it (Zernio).
    spendCapMinor: bigint("spend_cap_minor", { mode: "bigint" }),
    tracked: boolean("tracked").notNull().default(false),
    connectionId: uuid("connection_id").references(() => metaConnection.id, { onDelete: "set null" }),
    access: text("access", { enum: ACCOUNT_ACCESS }).notNull().default("ok"),
    syncRequestedAt: timestamp("sync_requested_at"),
    syncLockedUntil: timestamp("sync_locked_until"),
    // Fence token of the current claim: the window rewrite only lands while it still matches.
    syncLease: uuid("sync_lease"),
    lastAttemptAt: timestamp("last_attempt_at"),
    lastSyncedAt: timestamp("last_synced_at"),
    // Every day from this one on was read (`periodGap`): the sync's windows without a break, and older data next to them.
    storedSince: date("stored_since"),
    lastSyncError: text("last_sync_error"),
    // Set: its days are read in parts, for a read of them ran out of time. 0 until a sync worked again, then the fewest rows
    // of a sync that keep it so (`partsFrom`).
    partsFrom: integer("parts_from"),
    // Zernio's sync.errorCategory after account.ads.sync_failed; cleared by sync_recovered or a sync through Zernio.
    zernioSyncProblem: text("zernio_sync_problem"),
    failures: integer("failures").notNull().default(0),
    waitUntil: timestamp("wait_until"),
    // Feature 012: when its ads were last scored; scored again once a sync is newer (null: due, e.g. after new rules).
    scoredAt: timestamp("scored_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("ad_account_access_check", sql`${table.access} in (${inList(ACCOUNT_ACCESS)})`), index("ad_account_connection_idx").on(table.connectionId)],
);

/** Which connections reach which ad account (a listing replaces the connection's rows). */
/**
 * Ad accounts a member removed from ADTsunami: their results are deleted and listings skip them until restored (the
 * connection may still reach them at Meta).
 */
export const removedAdAccount = pgTable("removed_ad_account", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  removedById: text("removed_by_id").references(() => user.id, { onDelete: "set null" }),
  removedAt: timestamp("removed_at").defaultNow().notNull(),
});

export const adAccountReach = pgTable(
  "ad_account_reach",
  {
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => metaConnection.id, { onDelete: "cascade" }),
  },
  (table) => [primaryKey({ columns: [table.adAccountId, table.connectionId] }), index("ad_account_reach_connection_idx").on(table.connectionId)],
);

export const CAMPAIGN_STATUSES = ["active", "paused", "in_process", "with_issues", "archived", "deleted"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** The own switch of an ad set or an ad (Meta's `status`, not what stands above it). */
export const OWN_STATUSES = ["active", "paused", "archived", "deleted"] as const;
export type OwnStatus = (typeof OWN_STATUSES)[number];

export const campaign = pgTable(
  "campaign",
  {
    id: text("id").primaryKey(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    objective: text("objective"),
    // App status (CAMPAIGN_STATUSES); null until first read. statusAt: time of its source, so an older one never wins.
    status: text("status", { enum: CAMPAIGN_STATUSES }),
    statusAt: timestamp("status_at"),
    // The campaign's own budget in major units of the account currency, read with its status; null when it has none
    // (the budget lives on its ad sets) or the read did not report it.
    dailyBudget: numeric("daily_budget", { precision: 20, scale: 2 }),
    lifetimeBudget: numeric("lifetime_budget", { precision: 20, scale: 2 }),
    budgetRemaining: numeric("budget_remaining", { precision: 20, scale: 2 }),
    // When the sync last found another switch or budget than ours: somebody changed it in Ads Manager. No later than that.
    changedAt: timestamp("changed_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("campaign_account_idx").on(table.adAccountId), check("campaign_status_check", sql`${table.status} in (${inList(CAMPAIGN_STATUSES)})`)],
);

/** One campaign on one day of the ad account's time zone, in the account currency (major units). */
export const campaignDay = pgTable(
  "campaign_day",
  {
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    spend: numeric("spend", { precision: 20, scale: 6 }).notNull(),
    impressions: bigint("impressions", { mode: "bigint" }).notNull(),
    clicks: bigint("clicks", { mode: "bigint" }).notNull(),
    // Null when Meta did not report results for the campaign.
    results: numeric("results", { precision: 20, scale: 4 }),
    resultType: text("result_type"),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.campaignId, table.day] }), index("campaign_day_account_day_idx").on(table.adAccountId, table.day)],
);

/** A Zernio hosted Meta login in progress; consumed once by the callback or by a later reconcile. */
export const zernioConnect = pgTable("zernio_connect", {
  stateHash: text("state_hash").primaryKey(),
  memberId: text("member_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  zernioConnectionId: text("zernio_connection_id").notNull(),
  profileId: text("profile_id").notNull().default(""),
  mode: text("mode", { enum: ZERNIO_MODES }).notNull().default("business"),
  expiresAt: timestamp("expires_at").notNull(),
});

// ---- Zernio webhooks (feature 003)

/** Delivery ids already processed (webhook-id header), kept 30 days: Zernio redelivers with the original id. */
export const zernioDelivery = pgTable(
  "zernio_delivery",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
  },
  (table) => [index("zernio_delivery_received_idx").on(table.receivedAt)],
);

// `lead_sla` is not queued any more; rows of it stay for 30 days and the way back needs it.
export const NOTIFICATION_KINDS = ["connection_broken", "ad_account_disabled", "lead_new", "lead_follow_up", "lead_sla", "lead_meeting", "alert_opened", "ad_change", "library_news"] as const;
export const NOTIFICATION_CHANNELS = ["email", "slack"] as const;

/**
 * Outbox: one row per transition and channel, inserted in the transition's transaction; the worker claims and sends it
 * for 24 hours, then dropped. `retry_at` is also the claim: a row on its way has it 10 minutes ahead. `waiting_for`: once
 * the message went to some, the ids of the members it did not reach; null means everybody it is for.
 */
export const notification = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    channel: text("channel", { enum: NOTIFICATION_CHANNELS }).notNull().default("email"),
    // Connection uuid, ad account id, lead uuid, alert uuid, or the member a mail with news of followed Pages is for.
    subjectId: text("subject_id").notNull(),
    // Problem code, Meta's disable reason, the follow-up time a reminder is about, or the time the news are from and to.
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    sentAt: timestamp("sent_at"),
    attempts: integer("attempts").notNull().default(0),
    retryAt: timestamp("retry_at"),
    waitingFor: text("waiting_for").array(),
  },
  (table) => [
    check("notification_kind_check", sql`${table.kind} in (${inList(NOTIFICATION_KINDS)})`),
    check("notification_channel_check", sql`${table.channel} in (${inList(NOTIFICATION_CHANNELS)})`),
    index("notification_pending_idx").on(table.createdAt).where(sql`sent_at is null`),
  ],
);

/** A channel that does not work now: nothing is sent there until `paused_until`; the first message that goes deletes the row. */
export const notificationPause = pgTable("notification_pause", {
  channel: text("channel", { enum: NOTIFICATION_CHANNELS }).primaryKey(),
  // In a row; 0 when nothing was tried, because no mail server is set.
  failures: integer("failures").notNull(),
  pausedAt: timestamp("paused_at").defaultNow().notNull(),
  pausedUntil: timestamp("paused_until").notNull(),
});

// ---- Leads (feature 004)

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** A Meta ad behind leads; the row exists from the first lead on and is filled by the worker (fetchedAt). */
export const ad = pgTable(
  "ad",
  {
    id: text("id").primaryKey(),
    adAccountId: text("ad_account_id"),
    campaignId: text("campaign_id"),
    adsetId: text("adset_id"),
    name: text("name"),
    adsetName: text("adset_name"),
    campaignName: text("campaign_name"),
    creativeId: text("creative_id"),
    thumbnail: bytea("thumbnail"),
    thumbnailType: text("thumbnail_type"),
    // Meta's short-lived source address; only ever fetched through the host allow-list.
    thumbnailUrl: text("thumbnail_url"),
    thumbnailFetchedAt: timestamp("thumbnail_fetched_at"),
    fetchedAt: timestamp("fetched_at"),
    failures: integer("failures").notNull().default(0),
    retryAt: timestamp("retry_at"),
    // Feature 008: what the ad looks like, read by the worker for tracked accounts (refreshed after 24 h).
    status: text("status").$type<AdStatus>(),
    creative: jsonb("creative").$type<AdCreative>(),
    creativeFetchedAt: timestamp("creative_fetched_at"),
    creativeFailures: integer("creative_failures").notNull().default(0),
    creativeRetryAt: timestamp("creative_retry_at"),
    // Feature 022: its own switch and Meta's effective_status (upper case), null until read; statusAt as on campaign.
    ownStatus: text("own_status", { enum: OWN_STATUSES }),
    effectiveStatus: text("effective_status"),
    statusAt: timestamp("status_at"),
    // As on campaign.
    changedAt: timestamp("changed_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("ad_pending_idx").on(table.retryAt).where(sql`fetched_at is null`),
    index("ad_account_idx").on(table.adAccountId),
    check("ad_own_status_check", sql`${table.ownStatus} in (${inList(OWN_STATUSES)})`),
  ],
);

/** An ad's creative images (feature 008): position 0 the main image or video poster, 1..10 carousel cards. */
export const adMedia = pgTable(
  "ad_media",
  {
    adId: text("ad_id")
      .notNull()
      .references(() => ad.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    bytes: bytea("bytes").notNull(),
    type: text("type").notNull(),
    /** Of position 0: a square JPEG of 240 px for lists, made by the worker (`makeSmall`); null until then, and again once `bytes` changes (trigger). */
    small: bytea("small"),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.adId, table.position] }), check("ad_media_position_check", sql`${table.position} between 0 and 10`)],
);

// Feature 017: a booked meeting comes before qualifying; a no-show stays open (the lead can be booked again).
export const LEAD_STAGES = ["new", "contacted", "meeting_booked", "qualified", "won", "no_show", "unreachable", "disqualified", "lost"] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
const LEAD_SOURCES = ["zernio", "native"] as const;
export type LeadAnswer = { key: string; question: string; answer: string };
export type LeadConsent = { key: string; checked: boolean };

/** One Meta lead, stored once by its leadgen id. Name, email, phone, answers and consents are personal data (SR-006). */
export const lead = pgTable(
  "lead",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    metaLeadId: text("meta_lead_id").notNull().unique(),
    source: text("source", { enum: LEAD_SOURCES }).notNull(),
    connectionId: uuid("connection_id").references(() => metaConnection.id, { onDelete: "set null" }),
    pageId: text("page_id"),
    formId: text("form_id"),
    formName: text("form_name"),
    adId: text("ad_id"),
    adsetId: text("adset_id"),
    campaignId: text("campaign_id"),
    // Through the ad or the campaign; null while the ad is not resolved yet.
    adAccountId: text("ad_account_id"),
    organic: boolean("organic").notNull().default(false),
    platform: text("platform"),
    createdTime: timestamp("created_time").notNull(),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
    fullName: text("full_name"),
    email: text("email"),
    phone: text("phone"),
    answers: jsonb("answers").$type<LeadAnswer[]>().notNull().default([]),
    consents: jsonb("consents").$type<LeadConsent[]>(),
    contentMissing: boolean("content_missing").notNull().default(false),
    stage: text("stage", { enum: LEAD_STAGES }).notNull().default("new"),
    inCrm: boolean("in_crm").notNull().default(false),
    inCrmAt: timestamp("in_crm_at"),
    crmRef: text("crm_ref"),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "set null" }),
    value: numeric("value", { precision: 20, scale: 2 }),
    currency: text("currency"),
    firstContactAt: timestamp("first_contact_at"),
    qualifiedAt: timestamp("qualified_at"),
    wonAt: timestamp("won_at"),
    closedAt: timestamp("closed_at"),
    erasedAt: timestamp("erased_at"),
    version: integer("version").notNull().default(1),
    // Feature 009: when routing and the new-lead alert ran (null until the lead is known to be ours).
    intakeAt: timestamp("intake_at"),
    followUpAt: timestamp("follow_up_at"),
    followUpNotifiedAt: timestamp("follow_up_notified_at"),
    // Not written any more: its alert was removed.
    slaAlertedAt: timestamp("sla_alerted_at"),
    // Feature 017: the meeting's time, the first time the lead reached Meeting booked and No-show (set once), and when
    // its reminder was queued (cleared when the time changes).
    meetingAt: timestamp("meeting_at"),
    meetingBookedAt: timestamp("meeting_booked_at"),
    meetingRemindedAt: timestamp("meeting_reminded_at"),
    noShowAt: timestamp("no_show_at"),
    // Taken out of the statistics by a member (a troll, a test): `src/lib/counted.ts`. The history says who and when.
    excludedAt: timestamp("excluded_at"),
    // The last change of the lead or its notes, for API clients. Set by the trigger `lead_touch` (0052), which leaves out
    // the columns that only say what the worker already did (a new column of that kind belongs on the trigger's list) and
    // the words of the questions in `answers`.
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("lead_stage_check", sql`${table.stage} in (${inList(LEAD_STAGES)})`),
    check("lead_source_check", sql`${table.source} in (${inList(LEAD_SOURCES)})`),
    index("lead_created_idx").on(table.createdTime.desc()),
    index("lead_stage_idx").on(table.stage),
    index("lead_owner_idx").on(table.ownerId),
    index("lead_campaign_idx").on(table.campaignId),
    index("lead_account_created_idx").on(table.adAccountId, table.createdTime),
    index("lead_ad_idx").on(table.adId),
    index("lead_follow_up_idx").on(table.followUpAt).where(sql`follow_up_at is not null`),
    index("lead_meeting_idx").on(table.meetingAt).where(sql`meeting_at is not null`),
  ],
);

export const LEAD_EVENT_TYPES = ["stage", "owner", "crm", "value", "note", "contact", "erased", "imported", "follow_up", "meeting", "recording", "sent", "counted"] as const;
export type LeadEventType = (typeof LEAD_EVENT_TYPES)[number];
/** Who changed a lead when it was not a member: an API key, a connected Ocean app or an AI client. */
export const ORIGIN_KINDS = ["api_key", "connection", "mcp"] as const;
export const CONTACT_KINDS = ["call", "email", "message", "meeting"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];

/** A lead's history; `body` (note and contact text) is personal data and is overwritten when the lead is erased. */
export const leadEvent = pgTable(
  "lead_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => lead.id, { onDelete: "cascade" }),
    type: text("type", { enum: LEAD_EVENT_TYPES }).notNull(),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    // Instead of a member; the name is kept as it was, also after the key or connection is gone.
    originKind: text("origin_kind", { enum: ORIGIN_KINDS }),
    originId: uuid("origin_id"),
    originName: text("origin_name"),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    contactKind: text("contact_kind", { enum: CONTACT_KINDS }),
    body: text("body"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("lead_event_type_check", sql`${table.type} in (${inList(LEAD_EVENT_TYPES)})`),
    // All of the origin and no member, or nothing of it.
    check("lead_event_origin_check", sql`num_nulls(${table.originKind}, ${table.originId}, ${table.originName}) = 3 or (num_nulls(${table.originKind}, ${table.originId}, ${table.originName}) = 0 and ${table.originKind} in (${inList(ORIGIN_KINDS)}) and ${table.actorId} is null)`),
    check("lead_event_contact_kind_check", sql`${table.contactKind} is null or ${table.contactKind} in (${inList(CONTACT_KINDS)})`),
    index("lead_event_lead_idx").on(table.leadId, table.createdAt),
  ],
);

export const RECORDING_STATUSES = ["uploading", "uploaded", "processing", "done", "failed"] as const;
export type RecordingStatus = (typeof RECORDING_STATUSES)[number];
/** Speaker: 1, 2, … in order of first appearance, null when the model labels none. Seconds from the start. */
export type RecordingSegment = { speaker: number | null; start: number; end: number; text: string };
export type RecordingSummary = { summary: string; agreements: string[]; nextSteps: string[] };

/**
 * A call recording attached to a lead (feature 018). The files live on the `recordings` volume (`<id>` the original,
 * `<id>.ogg` the audio sent for transcription), never in Postgres. File name, transcript, segments and summary are
 * personal data: never logged, deleted with the lead (erasure deletes rows and files).
 */
export const leadRecording = pgTable(
  "lead_recording",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => lead.id, { onDelete: "cascade" }),
    fileName: text("file_name").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms"),
    status: text("status", { enum: RECORDING_STATUSES }).notNull().default("uploading"),
    error: text("error"),
    transcript: text("transcript"),
    segments: jsonb("segments").$type<RecordingSegment[]>(),
    summary: jsonb("summary").$type<RecordingSummary>(),
    sttModel: text("stt_model"),
    llmModel: text("llm_model"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Of the original, computed once when it is first sent to Hydrophone; and the link to its copy there.
    sha256: text("sha256"),
    remoteUrl: text("remote_url"),
  },
  (table) => [check("lead_recording_status_check", sql`${table.status} in (${inList(RECORDING_STATUSES)})`), index("lead_recording_lead_idx").on(table.leadId, table.createdAt)],
);

export const LEAD_ALERT_PREFERENCES = ["mine", "all", "off"] as const;
export type LeadAlertPreference = (typeof LEAD_ALERT_PREFERENCES)[number];
export const DIGEST_PREFERENCES = ["off", "daily", "weekly"] as const;

/**
 * A member's own notification settings (feature 009); no row means the defaults. `lead_alerts`: `mine` (leads assigned
 * to me, or every lead nobody is assigned to), `all`, `off`. `digest` (feature 010): the email report `off`, `daily` or
 * `weekly`; `alerts`: emails about opened alerts; `library_news`: the
 * daily email about the Pages the member follows (feature 031).
 */
export const memberPreference = pgTable(
  "member_preference",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    leadAlerts: text("lead_alerts", { enum: LEAD_ALERT_PREFERENCES }).notNull().default("mine"),
    digest: text("digest", { enum: DIGEST_PREFERENCES }).notNull().default("weekly"),
    alerts: boolean("alerts").notNull().default(true),
    libraryNews: boolean("library_news").notNull().default(true),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("member_preference_lead_alerts_check", sql`${table.leadAlerts} in (${inList(LEAD_ALERT_PREFERENCES)})`),
    check("member_preference_digest_check", sql`${table.digest} in (${inList(DIGEST_PREFERENCES)})`),
  ],
);

// ---- Statistics (feature 005)

/** One ad on one day of the ad account's time zone (major units); campaign_day rows are the sums of these. */
export const adDay = pgTable(
  "ad_day",
  {
    adId: text("ad_id").notNull(),
    day: date("day").notNull(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").notNull(),
    adsetId: text("adset_id"),
    spend: numeric("spend", { precision: 20, scale: 6 }).notNull(),
    impressions: bigint("impressions", { mode: "bigint" }).notNull(),
    clicks: bigint("clicks", { mode: "bigint" }).notNull(),
    results: numeric("results", { precision: 20, scale: 4 }),
    resultType: text("result_type"),
    // Feature 020: null on days stored before these were read, or when Meta sent them in an unknown shape.
    linkClicks: bigint("link_clicks", { mode: "bigint" }),
    landingPageViews: bigint("landing_page_views", { mode: "bigint" }),
    // 3-second video plays (actions → video_view) and ThruPlays.
    videoPlays: bigint("video_plays", { mode: "bigint" }),
    thruplays: bigint("thruplays", { mode: "bigint" }),
    // Feature 026: null in the same cases. Purchases and their value (account currency) as Meta attributes them, of one type.
    outboundClicks: bigint("outbound_clicks", { mode: "bigint" }),
    purchases: bigint("purchases", { mode: "bigint" }),
    purchaseValue: numeric("purchase_value", { precision: 20, scale: 6 }),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.adId, table.day] }),
    index("ad_day_account_day_idx").on(table.adAccountId, table.day),
    index("ad_day_campaign_day_idx").on(table.campaignId, table.day),
  ],
);

export const adset = pgTable(
  "adset",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    adAccountId: text("ad_account_id").notNull(),
    name: text("name").notNull(),
    // Feature 022: its own switch and Meta's effective_status (upper case), null until read; statusAt as on campaign.
    ownStatus: text("own_status", { enum: OWN_STATUSES }),
    effectiveStatus: text("effective_status"),
    statusAt: timestamp("status_at"),
    // Major units of the account currency; null when the campaign holds the budget.
    dailyBudget: numeric("daily_budget", { precision: 20, scale: 2 }),
    lifetimeBudget: numeric("lifetime_budget", { precision: 20, scale: 2 }),
    // When it stops; null without an end, or not read yet.
    endTime: timestamp("end_time"),
    // As on campaign.
    changedAt: timestamp("changed_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("adset_account_idx").on(table.adAccountId), check("adset_own_status_check", sql`${table.ownStatus} in (${inList(OWN_STATUSES)})`)],
);

export const PERIOD_LEVELS = ["account", "campaign", "adset", "ad"] as const;
export type PeriodLevel = (typeof PERIOD_LEVELS)[number];
/** What Meta counts over a whole period: people, and beside them its own impressions and spend, so that a ratio is of one read. */
export type PeriodFigures = { reach: number; impressions: number; spend: number; uniqueOutboundClicks: number | null };

/** The figures of every object of one level of an ad account over a period that do not add up (feature 026), by id, kept 6 hours. */
export const periodCache = pgTable(
  "period_cache",
  {
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    level: text("level", { enum: PERIOD_LEVELS }).notNull(),
    since: date("since").notNull(),
    until: date("until").notNull(),
    objects: jsonb("objects").$type<Record<string, PeriodFigures>>().notNull(),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.adAccountId, table.level, table.since, table.until] }), check("period_cache_level_check", sql`${table.level} in (${inList(PERIOD_LEVELS)})`)],
);

// ---- Ad analysis (feature 020)

export const BACKFILL_STATUSES = ["running", "done", "failed"] as const;
export type BackfillStatus = (typeof BACKFILL_STATUSES)[number];

/**
 * "Fetch older data" of one ad account: the worker reads calendar months older than the sync window, newest first.
 * `next_until`: last day of the next month to read (null once finished); `fetched_since`: the oldest month with data.
 */
export const adBackfill = pgTable(
  "ad_backfill",
  {
    adAccountId: text("ad_account_id")
      .primaryKey()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    status: text("status", { enum: BACKFILL_STATUSES }).notNull(),
    nextUntil: date("next_until"),
    fetchedSince: date("fetched_since"),
    error: text("error"),
    failures: integer("failures").notNull().default(0),
    waitUntil: timestamp("wait_until"),
    lockedUntil: timestamp("locked_until"),
    // Fence token of the current claim, as ad_account.sync_lease.
    lease: uuid("lease"),
    requestedAt: timestamp("requested_at").notNull(),
    finishedAt: timestamp("finished_at"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("ad_backfill_status_check", sql`${table.status} in (${inList(BACKFILL_STATUSES)})`)],
);

/** One segment of a breakdown: Meta's figures only (CRM leads cannot be split). `unnamed`: it had results Meta gave no kind, so they are not known and it is judged by nothing. */
export type BreakdownSegment = { key: string; spend: number; impressions: number; linkClicks: number | null; results: number | null; unnamed?: boolean };

/** A breakdown read live from Meta (placement, age or gender of one object and period), kept 6 hours. */
export const breakdownCache = pgTable(
  "breakdown_cache",
  {
    key: text("key").primaryKey(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    segments: jsonb("segments").$type<BreakdownSegment[]>().notNull(),
    resultType: text("result_type"),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [index("breakdown_cache_account_idx").on(table.adAccountId, table.fetchedAt)],
);

/** A named analysis view saved for the whole team (phase B): only the filter query, applied on any ad account. */
export const analysisView = pgTable(
  "analysis_view",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    query: text("query").notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("analysis_view_name_idx").on(sql`lower(${table.name})`), check("analysis_view_name_check", sql`char_length(${table.name}) between 1 and 60`)],
);

export const REPORT_STATES = ["draft", "waiting", "making", "ready", "failed", "expired"] as const;
export type ReportState = (typeof REPORT_STATES)[number];
export const REPORT_TEMPLATES = ["client", "team"] as const;
export type ReportTemplate = (typeof REPORT_TEMPLATES)[number];

/**
 * A PDF report (feature 028): the figures as they stood when it was drafted (`frozen`, never a person), its comment and
 * where its file is. Only an approved one is made; every change of what it says raises `version` and takes the approval
 * back. `expired`: the file went after 7 days, the figures stay. No foreign key to the account, whose reports outlive it;
 * `author` is the member's name at that time.
 */
export const report = pgTable(
  "report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id").notNull(),
    accountName: text("account_name").notNull(),
    since: date("since").notNull(),
    until: date("until").notNull(),
    template: text("template", { enum: REPORT_TEMPLATES }).notNull(),
    locale: text("locale").$type<Locale>().notNull(),
    frozen: jsonb("frozen").$type<Frozen>().notNull(),
    comment: text("comment").notNull().default(""),
    version: integer("version").notNull().default(1),
    state: text("state", { enum: REPORT_STATES }).notNull().default("draft"),
    error: text("error"),
    /** Times the worker began to make it since it was last asked to: one that ends the worker is not begun a third time. */
    attempts: integer("attempts").notNull().default(0),
    sizeBytes: integer("size_bytes"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    author: text("author").notNull(),
    approvedById: text("approved_by_id").references(() => user.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at"),
    madeAt: timestamp("made_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("report_state_check", sql`${table.state} in (${inList(REPORT_STATES)}) and (${table.state} = 'failed') = (${table.error} is not null) and (${table.state} = 'draft') = (${table.approvedAt} is null)`),
    check("report_template_check", sql`${table.template} in (${inList(REPORT_TEMPLATES)}) and ${table.locale} in ('pl', 'en')`),
    index("report_created_idx").on(table.createdAt),
  ],
);

// ---- Alerts and reports (feature 010)

export const ALERT_KINDS = ["cpl_above", "spend_no_leads", "frequency_above", "budget_ending", "cost_per_qualified_above", "cost_per_meeting_above"] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export const ALERT_WINDOWS = [1, 3, 7] as const;
export const ALERT_CHANNELS = ["email", "slack"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];
const ALERT_SUBJECTS = ["account", "campaign"] as const;
export type AlertSubjectType = (typeof ALERT_SUBJECTS)[number];

/**
 * A team rule the worker checks after every sync and hourly. Scope: every tracked account (both ids null), one account,
 * or one campaign (both ids). Threshold in major units of the account currency, × (frequency) or % (spend cap used).
 */
export const alertRule = pgTable(
  "alert_rule",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: ALERT_KINDS }).notNull(),
    scopeAccountId: text("scope_account_id").references(() => adAccount.id, { onDelete: "cascade" }),
    scopeCampaignId: text("scope_campaign_id").references(() => campaign.id, { onDelete: "cascade" }),
    threshold: numeric("threshold", { precision: 20, scale: 4 }).notNull(),
    windowDays: integer("window_days").notNull().default(7),
    channels: text("channels").array().$type<AlertChannel[]>().notNull().default(sql`'{email}'`),
    active: boolean("active").notNull().default(true),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("alert_rule_kind_check", sql`${table.kind} in (${inList(ALERT_KINDS)})`),
    check("alert_rule_window_check", sql`${table.windowDays} in (${sql.raw(ALERT_WINDOWS.join(", "))})`),
    check("alert_rule_channels_check", sql`${table.channels} <@ array[${inList(ALERT_CHANNELS)}]::text[]`),
    check("alert_rule_scope_check", sql`${table.scopeCampaignId} is null or ${table.scopeAccountId} is not null`),
    check("alert_rule_threshold_check", sql`${table.threshold} > 0`),
  ],
);

/**
 * One time a rule's condition held for an account or campaign: open until the condition is false at an evaluation
 * (resolved_at). At most one open alert per rule and subject. `value` and `threshold`: the last figures seen (for a
 * campaign's lifetime budget, the remaining budget against one day of its recent spend). `snoozed_until`: no
 * notification before then.
 */
export const alert = pgTable(
  "alert",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => alertRule.id, { onDelete: "cascade" }),
    subjectType: text("subject_type", { enum: ALERT_SUBJECTS }).notNull(),
    subjectId: text("subject_id").notNull(),
    value: numeric("value", { precision: 20, scale: 4 }).notNull(),
    threshold: numeric("threshold", { precision: 20, scale: 4 }).notNull(),
    openedAt: timestamp("opened_at").defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at"),
    snoozedUntil: timestamp("snoozed_until"),
  },
  (table) => [
    check("alert_subject_type_check", sql`${table.subjectType} in (${inList(ALERT_SUBJECTS)})`),
    uniqueIndex("alert_open_idx").on(table.ruleId, table.subjectType, table.subjectId).where(sql`resolved_at is null`),
    index("alert_resolved_idx").on(table.resolvedAt),
  ],
);

/**
 * Reach and impressions of an ad account's campaigns over one alert window ending on `day` (the account's today), read
 * live (reach is not additive over days) with one call per account and kept an hour.
 */
export const campaignReach = pgTable(
  "campaign_reach",
  {
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    windowDays: integer("window_days").notNull(),
    day: date("day").notNull(),
    campaigns: jsonb("campaigns").$type<Record<string, { reach: number; impressions: number }>>().notNull(),
    fetchedAt: timestamp("fetched_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.adAccountId, table.windowDays, table.day] })],
);

// ---- Winners and creative fatigue (feature 012)

/**
 * One ad's badge against its ad account over the team's window (`window_days`), recomputed by the worker after each
 * sync. Money in the account currency; `ctr_*` are fractions; `frequency` is over the last 7 days.
 */
export const adScore = pgTable(
  "ad_score",
  {
    adId: text("ad_id")
      .primaryKey()
      .references(() => ad.id, { onDelete: "cascade" }),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    badge: text("badge", { enum: AD_BADGES }).$type<AdBadge>().notNull(),
    tired: boolean("tired").notNull().default(false),
    windowDays: integer("window_days").notNull(),
    spend: numeric("spend", { precision: 20, scale: 6 }).notNull(),
    leads: integer("leads").notNull(),
    qualified: integer("qualified").notNull(),
    cpl: numeric("cpl", { precision: 20, scale: 6 }),
    baselineCpl: numeric("baseline_cpl", { precision: 20, scale: 6 }),
    cpq: numeric("cpq", { precision: 20, scale: 6 }),
    baselineCpq: numeric("baseline_cpq", { precision: 20, scale: 6 }),
    frequency: numeric("frequency", { precision: 10, scale: 4 }),
    ctrRecent: numeric("ctr_recent", { precision: 10, scale: 8 }),
    ctrBefore: numeric("ctr_before", { precision: 10, scale: 8 }),
    reasons: jsonb("reasons").$type<ScoreReason[]>().notNull(),
    computedAt: timestamp("computed_at").defaultNow().notNull(),
  },
  (table) => [check("ad_score_badge_check", sql`${table.badge} in (${inList(AD_BADGES)})`), index("ad_score_account_idx").on(table.adAccountId, table.badge)],
);

/**
 * Reach and impressions of one ad over a period (`window_key` = `last7:<until>`, the account's today), read once per
 * sync day with one insights call per ad account (reach is not additive over days).
 */
export const adWindow = pgTable(
  "ad_window",
  {
    adId: text("ad_id").notNull(),
    windowKey: text("window_key").notNull(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    reach: bigint("reach", { mode: "number" }).notNull(),
    impressions: bigint("impressions", { mode: "number" }).notNull(),
    readAt: timestamp("read_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.adId, table.windowKey] }), index("ad_window_account_idx").on(table.adAccountId, table.windowKey)],
);

/** A digest claimed for a member and period (`daily:<day>` or `weekly:<monday>`): sent once, tried for as long as it is due. */
export const digestSent = pgTable(
  "digest_sent",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    periodKey: text("period_key").notNull(),
    attempts: integer("attempts").notNull().default(1),
    attemptedAt: timestamp("attempted_at").defaultNow().notNull(),
    sentAt: timestamp("sent_at"),
  },
  (table) => [primaryKey({ columns: [table.userId, table.periodKey] })],
);

// ---- Campaign control (feature 014) and publishing from the generator (feature 015)

/** The objects that have a switch: campaigns, ad sets and ads. */
export const AD_OBJECTS = ["campaign", "adset", "ad"] as const;
export type AdObject = (typeof AD_OBJECTS)[number];
export const AD_CHANGE_OBJECTS = [...AD_OBJECTS, "creative", "form", "image", "video"] as const;
export type AdChangeObject = (typeof AD_CHANGE_OBJECTS)[number];
export const AD_CHANGE_FIELDS = ["status", "daily_budget", "lifetime_budget", "create", "delete", "edit", "copy"] as const;
export type AdChangeField = (typeof AD_CHANGE_FIELDS)[number];
export const AD_CHANGE_STATES = ["pending", "applied", "failed"] as const;
/** Who asked for a change: a member (`requested_by`) or an account's autopilot policy (feature 019, no member). */
export const AD_CHANGE_ACTORS = ["member", "autopilot"] as const;

/**
 * Every change made to a live ad account (constitution IV): who asked, what, the value before (read live just before)
 * and after. Status values are `active`/`paused`; budgets are Meta's offset units of `currency` (what Meta stores).
 * Feature 015: `create` (before empty, after the exact body sent as JSON, `object_id` the publish step
 * `<publish id>:<step>`, `read_back` the id Meta gave it) and `delete` (its switch → deleted or archived);
 * `campaign_id` is null for what was created before its campaign existed.
 * Feature 022, members only: `edit` (before and after the changed settings as JSON, `Recorded` in `ad-edit-text.ts`; an
 * ad's edit keeps the new picture and creative in `made`) and `copy` (before what is copied as JSON, after the copy's
 * name, `made` the new id of every object copied so far by the id it was copied from, `read_back` the new top object's id); a lead form created by itself (`create`,
 * `object_id` `form:<dialog key>`) or archived (`delete`, before its Page and state as JSON); an own video sent to an ad
 * account's library (`create`, `object_id` `<ad account>:<ad_video id>`, `made` Meta's id or Zernio's job until it is ready).
 * Append-only: a trigger in the migration only lets a row start `pending` and move once to `applied` or `failed`
 * (with `applied_at`, `error_code` and `read_back`, the live value read after the write); while it is pending only
 * `made` of a copy, of an ad's edit or of a video grows. The idempotency key comes
 * from the confirmation dialog, so a double click or a retry finds the row instead of writing again; at most one
 * pending change per object. No foreign keys to accounts or connections: the history outlives them.
 */
export const adChange = pgTable(
  "ad_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id").notNull(),
    source: text("source", { enum: CONNECTION_KINDS }).notNull(),
    adAccountId: text("ad_account_id").notNull(),
    campaignId: text("campaign_id"),
    objectType: text("object_type", { enum: AD_CHANGE_OBJECTS }).notNull(),
    objectId: text("object_id").notNull(),
    objectName: text("object_name").notNull(),
    field: text("field", { enum: AD_CHANGE_FIELDS }).notNull(),
    before: text("before").notNull(),
    after: text("after").notNull(),
    currency: text("currency"),
    requestedBy: text("requested_by").references(() => user.id),
    actor: text("actor", { enum: AD_CHANGE_ACTORS }).notNull().default("member"),
    requestedAt: timestamp("requested_at").defaultNow().notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    state: text("state", { enum: AD_CHANGE_STATES }).notNull().default("pending"),
    appliedAt: timestamp("applied_at"),
    errorCode: text("error_code"),
    readBack: text("read_back"),
    made: jsonb("made").$type<Record<string, string>>(),
  },
  (table) => [
    check("ad_change_object_type_check", sql`${table.objectType} in (${inList(AD_CHANGE_OBJECTS)})`),
    check("ad_change_field_check", sql`${table.field} in (${inList(AD_CHANGE_FIELDS)})`),
    check("ad_change_state_check", sql`${table.state} in (${inList(AD_CHANGE_STATES)})`),
    check("ad_change_source_check", sql`${table.source} in (${inList(CONNECTION_KINDS)})`),
    check("ad_change_actor_check", sql`${table.actor} in (${inList(AD_CHANGE_ACTORS)}) and (${table.actor} = 'member') = (${table.requestedBy} is not null)`),
    // Statuses switch between active and paused only; budgets are whole offset units of a campaign or ad set; a create
    // starts from nothing with its body; only a member edits, copies, archives or deletes, never autopilot, which only
    // pauses and changes daily budgets.
    check(
      "ad_change_value_check",
      sql`case ${table.field}
        when 'status' then ${table.objectType} in ('campaign', 'adset', 'ad') and (${table.after} = 'paused' or (${table.after} = 'active' and ${table.actor} = 'member'))
        when 'create' then ${table.before} = '' and ${table.after} like '{%}' and ${table.actor} = 'member'
        when 'delete' then ((${table.objectType} in ('campaign', 'adset', 'ad') and ${table.before} in ('active', 'paused') and ${table.after} in ('deleted', 'archived')) or (${table.objectType} = 'form' and ${table.before} like '{%}' and ${table.after} = 'archived')) and ${table.actor} = 'member'
        when 'edit' then ${table.objectType} in ('campaign', 'adset', 'ad') and ${table.before} like '{%}' and ${table.after} like '{%}' and ${table.currency} is not null and ${table.actor} = 'member'
        when 'copy' then ${table.objectType} in ('campaign', 'adset', 'ad') and ${table.before} like '{%}' and length(${table.after}) between 1 and 200 and ${table.actor} = 'member'
        else ${table.objectType} in ('campaign', 'adset') and ${table.after} ~ '^[1-9][0-9]{0,17}$' and ${table.currency} is not null and (${table.field} = 'daily_budget' or ${table.actor} = 'member') end`,
    ),
    uniqueIndex("ad_change_one_pending_idx").on(table.objectId).where(sql`state = 'pending'`),
    index("ad_change_requested_idx").on(table.requestedAt),
    index("ad_change_member_idx").on(table.requestedBy, table.requestedAt),
    index("ad_change_campaign_idx").on(table.campaignId, table.requestedAt),
    index("ad_change_object_idx").on(table.objectId, table.requestedAt),
  ],
);

/**
 * What a member was shown before confirming a change (constitution IV, enforced on the server): the change dialog's live
 * values per field (`status`, `daily_budget`, `lifetime_budget`; null when the object holds none), the publish
 * summary (`publish`, the digest of what it showed), or feature 022's `edit` (both sides of the edit, exactly as they
 * will be written), `copy` (what will be copied), `delete` (its switch and a digest of what it holds, or a lead form's
 * Page and state), `create` (a lead form's body) and `place:<kind>:<key>` (a location the member's own search found,
 * kept a day). `applyChange` and `startPublish` need a
 * matching row less than 10 minutes old with the same key and member.
 */
export const changePreview = pgTable(
  "change_preview",
  {
    key: uuid("key").notNull(),
    field: text("field").notNull(),
    memberId: text("member_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    objectType: text("object_type").notNull(),
    objectId: text("object_id").notNull(),
    value: text("value"),
    name: text("name"),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.key, table.field] }), index("change_preview_expires_idx").on(table.expiresAt)],
);

// ---- Meta's Ad Library (feature 031): ads of other advertisers, never a part of ours

export const LIBRARY_PICTURES = ["due", "done", "none"] as const;

/** An ad of Meta's Ad Library, found by a search or read with a followed Page. Everything in it is foreign input. */
export const libraryAd = pgTable(
  "library_ad",
  {
    id: text("id").primaryKey(),
    pageId: text("page_id").notNull(),
    pageName: text("page_name").notNull(),
    content: jsonb("content").$type<LibraryContent>().notNull(),
    startedOn: date("started_on"),
    stoppedOn: date("stopped_on"),
    active: boolean("active").notNull(),
    euReach: integer("eu_reach"),
    // Meta's signed address, on the server only, gone once the picture is kept or cannot be had.
    pictureUrl: text("picture_url"),
    picture: bytea("picture"),
    pictureState: text("picture_state", { enum: LIBRARY_PICTURES }).notNull().default("none"),
    idea: jsonb("idea").$type<LibraryIdea>(),
    firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
    // The daily reading of its Page: when it met the ad first and when it noticed the end; null when only a search found it.
    followedSeenAt: timestamp("followed_seen_at"),
    followedEndedAt: timestamp("followed_ended_at"),
    // Until then it stays without being saved or its Page followed: 7 days after a search, 30 after the Page is let go.
    keepUntil: timestamp("keep_until").notNull(),
  },
  (table) => [
    check("library_ad_picture_check", sql`${table.pictureState} in (${inList(LIBRARY_PICTURES)}) and (${table.pictureState} = 'done') = (${table.picture} is not null) and (${table.pictureState} = 'due') = (${table.pictureUrl} is not null)`),
    index("library_ad_page_idx").on(table.pageId),
    index("library_ad_keep_idx").on(table.keepUntil),
  ],
);

/** A Page the team follows, for as long as the row is there. */
export const libraryPage = pgTable("library_page", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  followedById: text("followed_by_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  // The last good reading, and the first one, whose ads are no news.
  readAt: timestamp("read_at"),
  firstReadAt: timestamp("first_read_at"),
  // Whether the last reading saw every running ad.
  whole: boolean("whole").notNull().default(true),
  // Since when its readings bring no ad at all: only a second one on another day ends the ads it had.
  emptySince: timestamp("empty_since"),
  retryAt: timestamp("retry_at"),
  failures: integer("failures").notNull().default(0),
  error: text("error"),
});

/** The team's saved ads: one row an ad, whoever saved it first. One taken out (`removed_at`) counts nowhere and can be brought back for a day. */
export const librarySaved = pgTable("library_saved", {
  adId: text("ad_id")
    .primaryKey()
    .references(() => libraryAd.id, { onDelete: "restrict" }),
  note: text("note").notNull().default(""),
  savedById: text("saved_by_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  removedAt: timestamp("removed_at"),
});

export const LIBRARY_CALLERS = ["member", "worker"] as const;

/** Every search of the library, of web and worker, for the limits of the hour; `wait_until`: Zernio said to wait, which holds for all. */
export const libraryCall = pgTable(
  "library_call",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    at: timestamp("at").defaultNow().notNull(),
    by: text("by", { enum: LIBRARY_CALLERS }).notNull(),
    memberId: text("member_id"),
    waitUntil: timestamp("wait_until"),
  },
  (table) => [check("library_call_by_check", sql`${table.by} in (${inList(LIBRARY_CALLERS)})`), index("library_call_at_idx").on(table.at)],
);

// ---- Ad generator (feature 006)

/** A brief (Value Equation fields) with an optional reference: a known winning ad or an uploaded image, plus pasted copy. */
export const adBrief = pgTable("ad_brief", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  brief: jsonb("brief").$type<Brief>().notNull(),
  referenceAdId: text("reference_ad_id").references(() => ad.id, { onDelete: "set null" }),
  referenceImage: bytea("reference_image"),
  referenceType: text("reference_type"),
  referenceCopy: text("reference_copy"),
  // Feature 024: what was chosen at each step of "New ad"; null for an ad made before it (its step is worked out).
  flow: jsonb("flow").$type<Partial<Flow>>(),
  // Feature 031: another advertiser's ad whose idea this one takes up; its picture never comes along.
  inspirationId: text("inspiration_id").references(() => libraryAd.id, { onDelete: "set null" }),
  // Every 7 words in a row of that ad, each as a hash (`runsOf`): what is written here is compared with them also once the
  // ad is gone or its idea let go of. Its words are not kept, but with patience they can be guessed from the hashes.
  foreignRuns: text("foreign_runs").array(),
  createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
  updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/** One generated (or edited) copy package of a brief; versions are never changed, an edit is a new version. */
export const adCopyVersion = pgTable(
  "ad_copy_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    briefId: uuid("brief_id")
      .notNull()
      .references(() => adBrief.id, { onDelete: "cascade" }),
    n: integer("n").notNull(),
    content: jsonb("content").$type<CopyPackage>().notNull(),
    flags: jsonb("flags").$type<Flag[]>().notNull().default([]),
    edited: boolean("edited").notNull().default(false),
    model: text("model").notNull(),
    // USD, Runware's reported cost (the estimate when it reports none); counts toward the monthly budget.
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull().default("0"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("ad_copy_version_brief_n_idx").on(table.briefId, table.n), index("ad_copy_version_created_idx").on(table.createdAt)],
);

export const WRITING_KINDS = ["details", "texts"] as const;
export type WritingKind = (typeof WRITING_KINDS)[number];
export const WRITING_STATES = ["waiting", "writing", "done", "failed", "cancelled"] as const;

/**
 * One run of the AI for a new ad (feature 029): the offer's details or a set of texts, written by the worker. `parts` is
 * what is written so far, never what an ad goes on with: finished details go into the brief, and a whole set of texts
 * becomes an `ad_copy_version`. For an ad filled on one screen (feature 035) it also keeps what the press asked for (`order`),
 * with the picture that follows the texts. What it cost is the row of `generation_cost` with its id as `task_uuid`, unique, so no
 * run pays twice.
 */
export const adWriting = pgTable(
  "ad_writing",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    briefId: uuid("brief_id")
      .notNull()
      .references(() => adBrief.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: WRITING_KINDS }).notNull(),
    state: text("state", { enum: WRITING_STATES }).notNull().default("waiting"),
    error: text("error"),
    hint: text("hint"),
    // What the texts are written from (`sourceOf`), read when the worker starts.
    source: text("source"),
    parts: jsonb("parts").$type<WritingParts>().notNull().default({}),
    versionId: uuid("version_id").references(() => adCopyVersion.id, { onDelete: "set null" }),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    // `accessEnds` of that member when they asked: the worker writes only while it is the same.
    accessEnds: integer("access_ends"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // The worker's last sign of life; a run without one for too long has died.
    beatAt: timestamp("beat_at"),
    // Set once nobody works on it any more and its cost is settled: a cancelled run ends a moment after its state.
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    check("ad_writing_kind_check", sql`${table.kind} in (${inList(WRITING_KINDS)})`),
    check("ad_writing_state_check", sql`${table.state} in (${inList(WRITING_STATES)}) and (${table.state} = 'failed') = (${table.error} is not null) and (${table.state} not in ('waiting', 'writing') or ${table.finishedAt} is null)`),
    uniqueIndex("ad_writing_active_idx").on(table.briefId, table.kind).where(sql`state in ('waiting', 'writing')`),
    index("ad_writing_brief_idx").on(table.briefId, table.kind, table.createdAt),
    index("ad_writing_open_idx").on(table.createdAt).where(sql`finished_at is null`),
  ],
);

export const AD_VIDEO_STATUSES = ["uploading", "checking", "ready", "refused"] as const;

/**
 * A member's own video for an ad (feature 022); the file is on the recordings volume (`ad-videos/<id>.mp4`), never here,
 * and its name on the member's computer is not kept. `libraries`: Meta's id of it in the library of each ad account it
 * was sent to, once ready there. Its poster is the `ad_image` with its `video_id`.
 */
export const adVideo = pgTable(
  "ad_video",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null for a video uploaded for an ad that already runs.
    briefId: uuid("brief_id").references(() => adBrief.id, { onDelete: "cascade" }),
    status: text("status", { enum: AD_VIDEO_STATUSES }).notNull().default("uploading"),
    error: text("error"),
    // As declared by the upload, then of the stored file.
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms"),
    libraries: jsonb("libraries").$type<Record<string, string>>().notNull().default({}),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("ad_video_status_check", sql`${table.status} in (${inList(AD_VIDEO_STATUSES)}) and (${table.status} = 'refused') = (${table.error} is not null)`),
    index("ad_video_brief_idx").on(table.briefId),
  ],
);

export const AD_IMAGE_STATUSES = ["pending", "done", "refused", "failed"] as const;

/** One generated image (async Runware task, own taskUUID); bytes are stored here once downloaded. */
export const adImage = pgTable(
  "ad_image",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Null only for a photo uploaded for an ad that already runs (feature 022).
    briefId: uuid("brief_id").references(() => adBrief.id, { onDelete: "cascade" }),
    copyVersionId: uuid("copy_version_id").references(() => adCopyVersion.id, { onDelete: "cascade" }),
    adIndex: integer("ad_index"),
    // The poster of a member's own video: a frame of it, which goes when the video goes.
    videoId: uuid("video_id")
      .unique()
      .references(() => adVideo.id, { onDelete: "cascade" }),
    // `upload`: a member's own photo or a video's frame; then `format` says so too and there is no prompt.
    model: text("model").notNull(),
    format: text("format").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    prompt: text("prompt").notNull(),
    taskUuid: uuid("task_uuid").notNull().unique(),
    status: text("status", { enum: AD_IMAGE_STATUSES }).notNull().default("pending"),
    image: bytea("image"),
    imageType: text("image_type"),
    seed: bigint("seed", { mode: "number" }),
    // USD: the estimate while pending, Runware's cost once done, 0 when refused or failed (not charged).
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull().default("0"),
    error: text("error"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    checkedAt: timestamp("checked_at"),
    doneAt: timestamp("done_at"),
  },
  (table) => [
    check("ad_image_status_check", sql`${table.status} in (${inList(AD_IMAGE_STATUSES)})`),
    check("ad_image_place_check", sql`(num_nulls(${table.briefId}, ${table.copyVersionId}, ${table.adIndex}) = 0 and ${table.videoId} is null) or (${table.model} = 'upload' and num_nonnulls(${table.briefId}, ${table.copyVersionId}, ${table.adIndex}) = 0)`),
    index("ad_image_version_idx").on(table.copyVersionId),
    index("ad_image_pending_idx").on(table.createdAt).where(sql`status = 'pending'`),
    index("ad_image_member_created_idx").on(table.createdById, table.createdAt),
  ],
);

/**
 * One question of a chat about a campaign and its answer (feature 033), written by the worker. The browser makes both ids:
 * a question sent again finds its row. `question` holds no personal data we know of (`hidden`: something was taken out);
 * `actions` are objects of ours, never anything the AI named. What it cost is the row of `generation_cost` with its id as
 * `task_uuid`; `cost_known`: the provider said what was used.
 */
export const campaignChatTurn = pgTable(
  "campaign_chat_turn",
  {
    id: uuid("id").primaryKey(),
    chatId: uuid("chat_id").notNull(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => campaign.id, { onDelete: "cascade" }),
    since: date("since").notNull(),
    until: date("until").notNull(),
    question: text("question").notNull(),
    hidden: boolean("hidden").notNull(),
    locale: text("locale").$type<Locale>().notNull(),
    model: text("model").$type<ChatModel>().notNull(),
    state: text("state", { enum: WRITING_STATES }).notNull().default("waiting"),
    // Also of a finished answer that was cut at its length limit.
    error: text("error"),
    answer: text("answer").notNull().default(""),
    actions: jsonb("actions").$type<ChatAction[]>().notNull().default([]),
    costKnown: boolean("cost_known").notNull().default(false),
    // When the figures it was answered from were read from Meta.
    dataAt: timestamp("data_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    // As on `ad_writing`, like the three times below.
    accessEnds: integer("access_ends").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    beatAt: timestamp("beat_at"),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    check("campaign_chat_turn_state_check", sql`${table.state} in (${inList(WRITING_STATES)}) and (${table.state} <> 'failed' or ${table.error} is not null) and (${table.state} not in ('waiting', 'writing') or ${table.finishedAt} is null)`),
    uniqueIndex("campaign_chat_turn_active_idx").on(table.chatId).where(sql`state in ('waiting', 'writing')`),
    index("campaign_chat_turn_chat_idx").on(table.chatId, table.createdAt),
    index("campaign_chat_turn_campaign_idx").on(table.campaignId, table.createdAt),
    index("campaign_chat_turn_open_idx").on(table.createdAt).where(sql`finished_at is null`),
  ],
);

export const GENERATION_KINDS = ["copy", "image", "manager", "audit", "builder", "form", "report", "idea", "chat"] as const;
export const AI_PROVIDERS = ["runware", "openrouter"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/**
 * Every AI task's cost (feature 006; feature 019 adds the manager, offer audit and builder kinds and OpenRouter,
 * feature 022 the form builder, feature 028 a report's comment, feature 031 another ad's idea, feature 033 the chat about a campaign; `builder` is what "New ad" (024) asks the team's text AI: an offer's details, and the texts without a Runware key;
 * `task_uuid`: Runware's task of a picture, the `ad_writing` run or the `campaign_chat_turn`):
 * reserved with the estimate before the task is sent, settled when the provider reports it. Each provider's monthly
 * budget counts its own rows. No foreign key: deleting a brief never lowers the month's spend or the hourly image count.
 */
export const generationCost = pgTable(
  "generation_cost",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: GENERATION_KINDS }).notNull(),
    provider: text("provider", { enum: AI_PROVIDERS }).notNull().default("runware"),
    memberId: text("member_id"),
    taskUuid: text("task_uuid").unique(),
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("generation_cost_kind_check", sql`${table.kind} in (${inList(GENERATION_KINDS)})`),
    check("generation_cost_provider_check", sql`${table.provider} in (${inList(AI_PROVIDERS)})`),
    index("generation_cost_created_idx").on(table.createdAt),
  ],
);

// ---- Publishing from the generator (feature 015)

export const PUBLISH_STATES = ["running", "created", "failed", "deleted"] as const;
export type PublishState = (typeof PUBLISH_STATES)[number];

/**
 * One publish of a generated ad (feature 015): what the member confirmed (`plan`, never changed), the progress of each
 * step (`progress`, the created ids) and its state. Every write is an `ad_change` row; `running_until` is the lease of
 * the request running it, so two runs never send the same step. No foreign keys to accounts: it outlives them.
 */
export const adPublish = pgTable(
  "ad_publish",
  {
    id: uuid("id").primaryKey(),
    briefId: uuid("brief_id").references(() => adBrief.id, { onDelete: "set null" }),
    copyVersionId: uuid("copy_version_id").references(() => adCopyVersion.id, { onDelete: "set null" }),
    adAccountId: text("ad_account_id").notNull(),
    connectionId: uuid("connection_id").notNull(),
    source: text("source", { enum: CONNECTION_KINDS }).notNull(),
    plan: jsonb("plan").$type<PublishPlan>().notNull(),
    progress: jsonb("progress").$type<Progress>().notNull().default({}),
    state: text("state", { enum: PUBLISH_STATES }).notNull().default("running"),
    errorCode: text("error_code"),
    runningUntil: timestamp("running_until"),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("ad_publish_state_check", sql`${table.state} in (${inList(PUBLISH_STATES)})`),
    check("ad_publish_source_check", sql`${table.source} in (${inList(CONNECTION_KINDS)})`),
    index("ad_publish_brief_idx").on(table.briefId),
    index("ad_publish_member_idx").on(table.createdById, table.createdAt),
  ],
);

// ---- AI campaign manager (feature 019)

/**
 * The goals and economics of one tracked ad account, in its currency (major units): the target CPL the plan judges
 * against, the optional Hormozi economics (30-day gross profit per customer, close rate %), the monthly lead goal and
 * the daily and weekly spend caps autopilot needs.
 */
export const adAccountGoal = pgTable("ad_account_goal", {
  adAccountId: text("ad_account_id")
    .primaryKey()
    .references(() => adAccount.id, { onDelete: "cascade" }),
  targetCpl: numeric("target_cpl", { precision: 20, scale: 2 }),
  profit30d: numeric("profit_30d", { precision: 20, scale: 2 }),
  closeRate: numeric("close_rate", { precision: 5, scale: 2 }),
  monthlyLeadGoal: integer("monthly_lead_goal"),
  dailySpendCap: numeric("daily_spend_cap", { precision: 20, scale: 2 }),
  weeklySpendCap: numeric("weekly_spend_cap", { precision: 20, scale: 2 }),
  updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * What a member assumes about the customers of one campaign (feature 025): their value or gross profit in the account's
 * currency, the share of it for marketing and the share of leads that become customers (both in %). `max_cpl` is their
 * product, the most a lead may cost. `alert_rule_id`: the `cpl_above` rule kept in step with it.
 */
export const campaignGoal = pgTable(
  "campaign_goal",
  {
    campaignId: text("campaign_id")
      .primaryKey()
      .references(() => campaign.id, { onDelete: "cascade" }),
    customerValue: numeric("customer_value", { precision: 20, scale: 2 }).notNull(),
    marketingPct: numeric("marketing_pct", { precision: 5, scale: 2 }).notNull(),
    closeRate: numeric("close_rate", { precision: 5, scale: 2 }).notNull(),
    maxCpl: numeric("max_cpl", { precision: 20, scale: 2 }).notNull(),
    alertRuleId: uuid("alert_rule_id").references(() => alertRule.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("campaign_goal_max_check", sql`${table.maxCpl} > 0`)],
);

export const AUTOPILOT_ACTIONS = ["pause_ad", "scale_budget", "cut_budget"] as const;
export type AutopilotAction = (typeof AUTOPILOT_ACTIONS)[number];

/**
 * One ad account's autopilot policy (constitution IV): which actions it may take and its hard caps. `stopped_on`: the
 * day (Europe/Warsaw) a failed change stopped it; it runs again the next day.
 */
export const managerAutopilot = pgTable(
  "manager_autopilot",
  {
    adAccountId: text("ad_account_id")
      .primaryKey()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    actions: jsonb("actions").$type<AutopilotAction[]>().notNull().default([]),
    maxStepPct: integer("max_step_pct").notNull().default(20),
    cooldownDays: integer("cooldown_days").notNull().default(3),
    maxChangesPerDay: integer("max_changes_per_day").notNull().default(5),
    enabledById: text("enabled_by_id").references(() => user.id, { onDelete: "set null" }),
    enabledAt: timestamp("enabled_at"),
    stoppedOn: date("stopped_on"),
    stopReason: text("stop_reason"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("manager_autopilot_caps_check", sql`${table.maxStepPct} between 5 and 30 and ${table.cooldownDays} between 1 and 14 and ${table.maxChangesPerDay} between 1 and 20`),
  ],
);

/** One plan run of one account: when, whether the AI wrote the texts, and its focus of the day. */
export const managerRun = pgTable(
  "manager_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    planDate: date("plan_date").notNull(),
    withAi: boolean("with_ai").notNull().default(false),
    focus: text("focus"),
    model: text("model"),
    aiError: text("ai_error"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("manager_run_account_idx").on(table.adAccountId, table.createdAt)],
);

export const RECOMMENDATION_KINDS = ["pause_adset", "pause_ad", "cut_budget", "scale_budget", "fix_rejected", "fix_nurture", "swap_creative", "refresh_creative", "more_ads", "new_test", "spend_ceiling"] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];
export const RECOMMENDATION_STATUSES = ["open", "applied", "dismissed", "expired", "superseded"] as const;
export type RecommendationStatus = (typeof RECOMMENDATION_STATUSES)[number];

/**
 * One recommendation of a plan run (feature 019): computed in code, every number it used in `snapshot`, the change it
 * proposes (`proposed`: a write for the 014 dialog, or a link), the AI's explanation if it wrote one. Applied rows point at
 * their `ad_change`; `error_code` is autopilot's last failure on it.
 */
export const managerRecommendation = pgTable(
  "manager_recommendation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => managerRun.id, { onDelete: "set null" }),
    planDate: date("plan_date").notNull(),
    kind: text("kind", { enum: RECOMMENDATION_KINDS }).notNull(),
    level: text("level", { enum: ["account", "campaign", "adset", "ad"] }).notNull(),
    objectId: text("object_id").notNull(),
    objectName: text("object_name").notNull(),
    snapshot: jsonb("snapshot").$type<Snapshot>().notNull(),
    proposed: jsonb("proposed").$type<Proposed>().notNull(),
    priority: integer("priority").notNull(),
    status: text("status", { enum: RECOMMENDATION_STATUSES }).notNull().default("open"),
    explanation: text("explanation"),
    explanationModel: text("explanation_model"),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at"),
    dismissReason: text("dismiss_reason"),
    adChangeId: uuid("ad_change_id"),
    errorCode: text("error_code"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("manager_recommendation_kind_check", sql`${table.kind} in (${inList(RECOMMENDATION_KINDS)})`),
    check("manager_recommendation_status_check", sql`${table.status} in (${inList(RECOMMENDATION_STATUSES)})`),
    uniqueIndex("manager_recommendation_open_idx").on(table.adAccountId, table.kind, table.objectId).where(sql`status = 'open'`),
    index("manager_recommendation_account_idx").on(table.adAccountId, table.planDate),
    // For deleting old runs, which looks for the rows of each.
    index("manager_recommendation_run_idx").on(table.runId),
  ],
);

export const TEST_VARIABLES = ["hook", "callout", "offer", "image", "form", "audience", "other"] as const;
export type TestVariable = (typeof TEST_VARIABLES)[number];
export const TEST_STATUSES = ["running", "won_a", "won_b", "no_winner", "stopped"] as const;

/** One split test of two ads of an account ("better": one per account per week); the variable is the constraint. */
export const managerTest = pgTable(
  "manager_test",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id")
      .notNull()
      .references(() => adAccount.id, { onDelete: "cascade" }),
    variable: text("variable", { enum: TEST_VARIABLES }).notNull(),
    hypothesis: text("hypothesis").notNull(),
    adAId: text("ad_a_id").notNull(),
    adBId: text("ad_b_id").notNull(),
    startedOn: date("started_on").notNull(),
    endsOn: date("ends_on").notNull(),
    status: text("status", { enum: TEST_STATUSES }).notNull().default("running"),
    note: text("note"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("manager_test_variable_check", sql`${table.variable} in (${inList(TEST_VARIABLES)})`),
    check("manager_test_status_check", sql`${table.status} in (${inList(TEST_STATUSES)})`),
    check("manager_test_ads_check", sql`${table.adAId} <> ${table.adBId} and ${table.endsOn} >= ${table.startedOn} and length(${table.hypothesis}) <= 500`),
    index("manager_test_account_idx").on(table.adAccountId, table.startedOn),
  ],
);

/** Phase B (offer audit): an offer brief per ad account (null: the team's default offer); the latest row wins. */
export const managerOffer = pgTable(
  "manager_offer",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id").references(() => adAccount.id, { onDelete: "cascade" }),
    offer: jsonb("offer").$type<Record<string, unknown>>().notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("manager_offer_account_idx").on(table.adAccountId, table.createdAt)],
);

/** Phase B: one value-equation audit of an offer (the offer as it was, the validated result, model and cost). */
export const managerOfferAudit = pgTable(
  "manager_offer_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offerId: uuid("offer_id").references(() => managerOffer.id, { onDelete: "set null" }),
    adAccountId: text("ad_account_id").references(() => adAccount.id, { onDelete: "cascade" }),
    offer: jsonb("offer").$type<Record<string, unknown>>().notNull(),
    result: jsonb("result").$type<Record<string, unknown>>().notNull(),
    provider: text("provider", { enum: AI_PROVIDERS }).notNull(),
    model: text("model").notNull(),
    cost: numeric("cost", { precision: 12, scale: 6 }).notNull().default("0"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("manager_offer_audit_account_idx").on(table.adAccountId, table.createdAt)],
);

/** A key for `/api/v1`: only its SHA-256 is stored. A key whose creator is gone or deactivated does not work. */
export const apiKey = pgTable(
  "api_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    scopes: text("scopes").array().notNull(),
    hash: text("hash").notNull().unique(),
    last4: text("last4").notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    // When an upgrade let it read more than it was made for (0061: conversations and notes); null for one made since.
    widenedAt: timestamp("widened_at"),
  },
  // For the API or for an assistant, never both (`isKeyFor`).
  (t) => [check("api_key_kind", sql`(${t.scopes} @> '{mcp}' and ${t.scopes} <@ '{mcp,write}') or (${t.scopes} @> '{read}' and ${t.scopes} <@ '{read,pii:read,write}')`)]
);

/**
 * How much each assistant read of conversations, "Ask AI" and the plan (feature 036), a row per day (UTC), key or sign-in and
 * tool. Never what: no text, argument or lead. Deleted after 180 days.
 */
export const mcpRead = pgTable(
  "mcp_read",
  {
    day: date("day").notNull(),
    // An `api_key` or an `oauth_grant`; its name as it was then.
    principalId: uuid("principal_id").notNull(),
    principalName: text("principal_name").notNull(),
    memberId: text("member_id").references(() => user.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    calls: integer("calls").notNull(),
    items: integer("items").notNull(),
    lastAt: timestamp("last_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.day, table.principalId, table.tool] }), index("mcp_read_principal_idx").on(table.principalId, table.day)],
);

/**
 * What already arrived, so that it applies once: a request with an Idempotency-Key (`sourceId` the API key) and, from
 * wave 3, an event of a connected app. Holds the answer, never personal data; kept 90 days.
 */
export const oceanInbox = pgTable(
  "ocean_inbox",
  {
    sourceId: uuid("source_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    requestHash: text("request_hash").notNull(),
    status: integer("status").notNull(),
    result: jsonb("result"),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.sourceId, table.eventId] }), index("ocean_inbox_received_idx").on(table.receivedAt)],
);

/**
 * A person's value as AI clients see it: a random token like [OSOBA_7F3K2Q]. The same value (by its fingerprint) keeps
 * its token; the value itself is encrypted and only decrypted for a member or for a tool's arguments.
 */
export const piiToken = pgTable(
  "pii_token",
  {
    token: text("token").primaryKey(),
    kind: text("kind").notNull(),
    valueHmac: text("value_hmac").notNull(),
    valueEnc: text("value_enc").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("pii_token_value_idx").on(table.kind, table.valueHmac)],
);

/** Whose data a token stands for (a lead's id, or `member:<id>`): erasing the lead deletes its tokens. */
export const piiTokenRef = pgTable(
  "pii_token_ref",
  {
    token: text("token")
      .notNull()
      .references(() => piiToken.token, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
  },
  (table) => [primaryKey({ columns: [table.token, table.subject] }), index("pii_token_ref_subject_idx").on(table.subject)],
);

/** The Ocean apps ADTsunami can be connected to. */
export const PEER_APPS = ["hydrophone", "mailocean"] as const;
export type PeerApp = (typeof PEER_APPS)[number];

/** A one-time code that lets another Ocean app connect; only its hash is kept. Good for 15 minutes and one try. */
export const connectionCode = pgTable("connection_code", {
  hash: text("hash").primaryKey(),
  app: text("app", { enum: PEER_APPS }).notNull(),
  // The only address the code works for: a page that got it by mistake cannot use it for itself.
  baseUrl: text("base_url").notNull(),
  createdById: text("created_by_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  usedAt: timestamp("used_at"),
});

/**
 * A connection with another Ocean app; both sides use the same id. `secretOut` signs what we send, `secretIn` checks what
 * arrives; both encrypted (AAD `app_connection:<id>:<column>`) and deleted when the connection is closed.
 */
export const appConnection = pgTable(
  "app_connection",
  {
    id: uuid("id").primaryKey(),
    app: text("app", { enum: PEER_APPS }).notNull(),
    baseUrl: text("base_url").notNull(),
    // Pending: we pasted a code and wait for the other side to accept it.
    state: text("state", { enum: ["pending", "active", "closed"] }).notNull(),
    secretOut: text("secret_out"),
    secretIn: text("secret_in"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    activatedAt: timestamp("activated_at"),
    closedAt: timestamp("closed_at"),
    lastSuccessAt: timestamp("last_success_at"),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at"),
  },
  (table) => [uniqueIndex("app_connection_active_idx").on(table.app).where(sql`${table.state} = 'active'`)],
);

/**
 * Events for the other Ocean apps, written in the transaction of what caused them and sent by the worker. Holds
 * references and choices, never personal data: the event is composed when it is sent. The id is the event's own, so a
 * retry is recognised.
 */
export const oceanOutbox = pgTable(
  "ocean_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    subjectType: text("subject_type", { enum: ["lead", "recording"] }).notNull(),
    subjectId: uuid("subject_id").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    origin: text("origin").notNull().default("adtsunami"),
    actorId: text("actor_id").references(() => user.id, { onDelete: "set null" }),
    occurredAt: timestamp("occurred_at").defaultNow().notNull(),
    notBefore: timestamp("not_before"),
    // Rejected: the other app refused it for good. Dead: every attempt failed; a member can send it again.
    state: text("state", { enum: ["pending", "delivered", "rejected", "dead"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
    leaseUntil: timestamp("lease_until"),
    leaseToken: uuid("lease_token"),
    errorCode: text("error_code"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [index("ocean_outbox_due_idx").on(table.nextAttemptAt).where(sql`${table.state} = 'pending'`), index("ocean_outbox_subject_idx").on(table.subjectId, table.type)],
);

/**
 * Which record of a connected app stands for which of ours. Outlives an erasure as an empty trace (`erasedAt`). A row of
 * the type "erased", under our own lead's id, says that the app erased the person of that lead (`erasedThere`).
 */
export const externalRef = pgTable(
  "external_ref",
  {
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id, { onDelete: "cascade" }),
    remoteType: text("remote_type").notNull(),
    remoteId: text("remote_id").notNull(),
    localType: text("local_type", { enum: ["lead"] }).notNull(),
    localId: uuid("local_id").notNull(),
    url: text("url"),
    // The last `record.status`, and when the change behind it was made.
    status: jsonb("status").$type<Record<string, unknown>>(),
    statusAt: timestamp("status_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    erasedAt: timestamp("erased_at"),
  },
  (table) => [primaryKey({ columns: [table.connectionId, table.remoteType, table.remoteId] }), index("external_ref_local_idx").on(table.localId)],
);

/**
 * Nothing writes this table since feature 034, which removed the question it was for (a person another app erased, who is
 * still a lead here). Its rows are traces in `external_ref` too (`queueErasures` copies them); dropped in a later release.
 */
export const erasureRequest = pgTable(
  "erasure_request",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    app: text("app", { enum: PEER_APPS }).notNull(),
    baseUrl: text("base_url").notNull(),
    leadId: uuid("lead_id")
      .notNull()
      .references(() => lead.id, { onDelete: "cascade" }),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
    decision: text("decision", { enum: ["erased", "kept"] }),
    decidedAt: timestamp("decided_at"),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
  },
  (table) => [uniqueIndex("erasure_request_lead_idx").on(table.leadId, table.app, table.baseUrl)],
);

export const PROPOSAL_KINDS = ["note", "contact", "follow_up", "stage"] as const;

/**
 * Nothing writes this table since feature 034, which removed the proposals of AI assistants it was for. What waited is
 * closed as `expired`, erasing the lead deletes its rows, and all go 90 days after `expiresAt`; dropped in a later release.
 */
export const oceanProposal = pgTable(
  "ocean_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: text("source", { enum: ["mcp", "connection"] }).notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceName: text("source_name").notNull(),
    kind: text("kind", { enum: PROPOSAL_KINDS }).notNull(),
    subjectType: text("subject_type", { enum: ["lead"] }).notNull(),
    subjectId: uuid("subject_id").notNull(),
    subjectVersion: integer("subject_version").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull(),
    state: text("state", { enum: ["pending", "approved", "rejected", "expired"] })
      .notNull()
      .default("pending"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedById: text("decided_by_id").references(() => user.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at"),
    errorCode: text("error_code"),
  },
  (table) => [index("ocean_proposal_state_idx").on(table.state, table.createdAt), index("ocean_proposal_subject_idx").on(table.subjectId)],
);

/** Phase B: drafts of the campaign builder that feature 024 replaced; read only, for the account, budget and audience of their brief. */
export const managerBuild = pgTable(
  "manager_build",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: text("ad_account_id").references(() => adAccount.id, { onDelete: "cascade" }),
    offerId: uuid("offer_id").references(() => managerOffer.id, { onDelete: "set null" }),
    inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("manager_build_account_idx").on(table.adAccountId, table.updatedAt)],
);
