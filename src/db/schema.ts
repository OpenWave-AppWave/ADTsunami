import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";

export * from "./auth-schema";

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
    acceptedUserId: text("accepted_user_id").references(() => user.id),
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
  "temporary_password_set",
  "member_deactivated",
  "member_reactivated",
  "password_reset_requested",
  "password_reset",
  "smtp_saved",
  "smtp_removed",
  "meta_connection_saved",
  "meta_connection_removed",
  "meta_connection_broken",
  "zernio_key_saved",
  "zernio_key_removed",
  "zernio_webhook_set_up",
  "zernio_webhook_removed",
  "zernio_webhook_event",
  "ad_account_disabled",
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

export const SETTING_NAMES = ["system_smtp", "zernio", "deployment_id", "zernio_webhook"] as const;

/**
 * Settings changed from the panel: `system_smtp` (system mail server, password encrypted), `zernio` (team API key,
 * encrypted, with its workspace and profile), `deployment_id` (random, generated once; names this deployment's Zernio profile),
 * `zernio_webhook` (this deployment's webhook at Zernio: id, address, encrypted signing secret, workspace).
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

const CONNECTION_KINDS = ["native", "zernio"] as const;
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
    accountsListedAt: timestamp("accounts_listed_at"),
    listLockedUntil: timestamp("list_locked_until"),
    waitUntil: timestamp("wait_until"),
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
    tracked: boolean("tracked").notNull().default(false),
    connectionId: uuid("connection_id").references(() => metaConnection.id, { onDelete: "set null" }),
    access: text("access", { enum: ACCOUNT_ACCESS }).notNull().default("ok"),
    syncRequestedAt: timestamp("sync_requested_at"),
    syncLockedUntil: timestamp("sync_locked_until"),
    // Fence token of the current claim: the window rewrite only lands while it still matches.
    syncLease: uuid("sync_lease"),
    lastAttemptAt: timestamp("last_attempt_at"),
    lastSyncedAt: timestamp("last_synced_at"),
    lastSyncError: text("last_sync_error"),
    // Zernio's sync.errorCategory after account.ads.sync_failed; cleared by sync_recovered or a sync through Zernio.
    zernioSyncProblem: text("zernio_sync_problem"),
    failures: integer("failures").notNull().default(0),
    waitUntil: timestamp("wait_until"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("ad_account_access_check", sql`${table.access} in (${inList(ACCOUNT_ACCESS)})`), index("ad_account_connection_idx").on(table.connectionId)],
);

/** Which connections reach which ad account (a listing replaces the connection's rows). */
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

export const NOTIFICATION_KINDS = ["connection_broken", "ad_account_disabled"] as const;

/** Outbox: one row per transition, inserted in the transition's transaction; the worker claims and emails it once. */
export const notification = pgTable(
  "notification",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    // Connection uuid or ad account id.
    subjectId: text("subject_id").notNull(),
    // Problem code, or Meta's disable reason.
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    sentAt: timestamp("sent_at"),
  },
  (table) => [
    check("notification_kind_check", sql`${table.kind} in (${inList(NOTIFICATION_KINDS)})`),
    index("notification_pending_idx").on(table.createdAt).where(sql`sent_at is null`),
  ],
);
