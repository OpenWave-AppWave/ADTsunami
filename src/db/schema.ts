import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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

export const SETTING_NAMES = ["system_smtp"] as const;

/** Settings changed from the panel; `system_smtp` holds the system mail server with its password encrypted. */
export const appSetting = pgTable(
  "app_setting",
  {
    name: text("name", { enum: SETTING_NAMES }).primaryKey(),
    value: text("value").notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("app_setting_name_check", sql`${table.name} in (${sql.raw(SETTING_NAMES.map((n) => `'${n}'`).join(", "))})`)],
);
