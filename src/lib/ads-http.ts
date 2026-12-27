/**
 * The only way ADTsunami talks to Meta and Zernio. Fixed hosts, credentials in the Authorization header, bounded time
 * and size. `adsRequest` sends only the calls on its allow-list (`ROUTES`), checked before anything is sent: reads, and
 * writes that manage ADTsunami's own Zernio profile, logins and webhook; it never changes an ad account. Changes to ad
 * accounts (feature 014: a status between active and paused, a daily or lifetime budget; feature 015: a paused ad for
 * leads, visits, sales or messages created from the generator with its campaign, ad set, creative, image and form, and deleting what a publish created;
 * feature 022: a member's edit, paused copy, archiving or deletion of a campaign, ad set or ad, with the picture and the
 * creative an edited ad needs, a lead form created or archived by itself, a member's own video in the account's library)
 * go only through `adsWrite`, which sends exactly what one confirmed, still pending
 * `ad_change` row says, on its own list (`WRITE_ROUTES`). `validateEdit` asks Meta whether it would take an edit and can
 * send nothing that changes anything. The only other host is the storage behind Zernio's upload (`isStorageUrl`).
 */

import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { adChange, adImage, adPublish, changePreview, metaConnection } from "@/db/schema";
import { CREATIVE_PARTS, KEPT_SPECS, KEPT_VALUES, LINK_KEYS, MAX_CONTENT, rebuiltCreative, VIDEO_KEYS } from "@/lib/ad-content";
import { BID_STRATEGIES, canonical, GEO_KEYS, PLACEMENTS, type Recorded, type Targeting } from "@/lib/ad-edit-text";
import { MAX_TARGETING } from "@/lib/ad-object";
import { LIBRARY_COUNTRIES } from "@/lib/ad-library-rows";
import { PREVIEW_FORMATS } from "@/lib/ad-preview";
import { GOALS, OBJECTIVES } from "@/lib/ad-goals";
import { MAX_VIDEO_BYTES } from "@/lib/ad-generator/constants";
import { CHAT_APPS, CHAT_LIMITS, type ChatApp, LEAD_CTAS, LEAD_LINK, LINK_CTAS, SALE_EVENTS } from "@/lib/ad-publish-plan";
import { videoBlob } from "@/lib/ad-videos";
import { db } from "@/lib/db";
import { CONTACT_FIELDS, CONTACT_TYPES, FORM_LIMITS, FORM_LOCALES, isHttpsUrl, LIVE_FORM_FIELDS } from "@/lib/lead-form";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { readCapped } from "@/lib/read-capped";
import { nativeTagsShape, zernioTagsShape } from "@/lib/url-tags";

const META_API_VERSION = "v27.0";
const DEFAULT_BASES = { meta: `https://graph.facebook.com/${META_API_VERSION}`, zernio: "https://api.zernio.com/v2" } as const;

export type Service = keyof typeof DEFAULT_BASES;
type Method = "GET" | "POST" | "PATCH" | "DELETE";

/**
 * Test hook (local compose only): META_GRAPH_URL and ZERNIO_API_URL replace the hosts only when both are set and their
 * host is exactly ADS_TEST_HOST. Any other combination is a configuration error, so credentials never go elsewhere.
 */
export function resolveBases(env: Record<string, string | undefined>): Record<Service, string> {
  const { ADS_TEST_HOST: host, META_GRAPH_URL: meta, ZERNIO_API_URL: zernio } = env;
  if (!host && !meta && !zernio) return { ...DEFAULT_BASES };
  if (!host || !meta || !zernio) throw new Error("ADS_TEST_HOST, META_GRAPH_URL and ZERNIO_API_URL must be set together");
  for (const url of [meta, zernio]) {
    if (new URL(url).hostname !== host) throw new Error("META_GRAPH_URL and ZERNIO_API_URL must point at ADS_TEST_HOST");
  }
  return { meta: meta.replace(/\/$/, ""), zernio: zernio.replace(/\/$/, "") };
}

let bases: Record<Service, string> | undefined;
function base(service: Service) {
  if (!bases) {
    bases = resolveBases(process.env);
    if (bases.meta !== DEFAULT_BASES.meta) console.warn(`ADS_TEST_HOST is set (${process.env.ADS_TEST_HOST}): Meta and Zernio calls go to a test server; never use this in production`);
  }
  return bases[service];
}

/** The one ad read (feature 004): only these fields, so the generic `/{id}` path cannot read anything else. */
export const AD_FIELDS = "id,name,account_id,adset_id,campaign_id,adset{name},campaign{name},creative{id,thumbnail_url,image_url}";
/** What an ad looks like (feature 008): status and creative, on the same `/{id}` path. */
export const AD_PREVIEW_FIELDS =
  "id,effective_status,creative{id,title,body,call_to_action_type,image_url,thumbnail_url,video_id,object_story_spec,asset_feed_spec,link_url,instagram_permalink_url}";
/** A video's fresh source address and poster (feature 008), read when a member presses Play. */
export const VIDEO_FIELDS = "source,picture";
/** Whether Meta finished processing a video in an ad account's library (feature 022). */
export const VIDEO_STATUS_FIELDS = "status";
/**
 * What a change shows and what is read back after it (feature 014), natively on `/{id}` and through Zernio's live read
 * of Meta fields: a campaign with its ad sets, an ad set, an ad.
 */
const BUDGET_FIELDS = "status,effective_status,daily_budget,lifetime_budget,budget_remaining";
export const CAMPAIGN_FIELDS = `id,name,account_id,${BUDGET_FIELDS},adsets.limit(200){id,name,${BUDGET_FIELDS},end_time}`;
export const ADSET_FIELDS = `id,name,account_id,campaign_id,${BUDGET_FIELDS},end_time`;
export const AD_STATUS_FIELDS = "id,name,account_id,campaign_id,status,effective_status";
// The ads an ad set holds (feature 015: a publish deletes an ad set only when nothing else is in it).
export const ADSET_ADS_FIELDS = "id,account_id,ads.limit(200){id}";
/** How a campaign or an ad set is set up (feature 016, the comparison's setup differences): reads only. */
export const CAMPAIGN_SETUP_FIELDS = "id,account_id,objective,buying_type,bid_strategy,daily_budget,lifetime_budget,start_time,stop_time";
export const ADSET_SETUP_FIELDS = "id,account_id,campaign_id,optimization_goal,billing_event,bid_strategy,daily_budget,lifetime_budget,start_time,end_time,targeting";

/** An ad set a new ad would join: what it promotes, and what it gives the ads in it (`ad-join.ts`). */
export const ADSET_JOIN_FIELDS =
  "id,name,account_id,campaign_id,destination_type,optimization_goal,promoted_object,is_dynamic_creative,status,effective_status,daily_budget,lifetime_budget,start_time,end_time,targeting,campaign{id,objective,status}";

/** The settings a member may edit (feature 022), read live before the form, at the confirmation and after the write. */
export const CAMPAIGN_EDIT_FIELDS = `id,name,account_id,${BUDGET_FIELDS},bid_strategy`;
export const ADSET_EDIT_FIELDS = `id,name,account_id,campaign_id,${BUDGET_FIELDS},bid_strategy,bid_amount,bid_constraints,start_time,end_time,targeting,campaign{id,name,bid_strategy,daily_budget,lifetime_budget}`;
/** An ad with its creative as an edit rebuilds it (feature 022); through Zernio the creative is read by its own id. */
export const CREATIVE_EDIT_FIELDS = CREATIVE_PARTS.join(",");
export const AD_EDIT_FIELDS = `id,name,account_id,campaign_id,status,effective_status,campaign{name},adset{name},creative{${CREATIVE_EDIT_FIELDS}}`;
/** What a campaign or an ad set holds (feature 022): what a copy copies and what goes with a removed one. */
const TREE_ADS = "ads.limit(200){id,name,adset_id,status,effective_status}";
export const CAMPAIGN_TREE_FIELDS = `id,name,account_id,status,effective_status,adsets.limit(200){id,status,end_time},${TREE_ADS}`;
export const ADSET_TREE_FIELDS = `id,name,account_id,campaign_id,status,effective_status,end_time,${TREE_ADS}`;
/** Locations by name (feature 022): the kinds of place the edit form takes, in the member's language. */
export const LOCATION_TYPES = JSON.stringify(Object.keys(GEO_KEYS));
export const SEARCH_LOCALES = ["pl_PL", "en_US"] as const;

/** Every ad set and ad of an account with its switch and budget (feature 022), for the campaigns view. */
export const ADSET_LIST_FIELDS = "id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,end_time";
export const AD_LIST_FIELDS = "id,name,adset_id,campaign_id,status,effective_status";

/** What an ad for sales or messages needs (feature 022): the account's pixels, and whether a Page's WhatsApp number takes ads. */
export const PIXEL_FIELDS = "id,name,last_fired_time,is_unavailable";
export const PAGE_CHAT_FIELDS = "id,has_whatsapp_business_number";
export const DSA_FIELDS = "default_dsa_beneficiary,default_dsa_payor";

/** Breakdowns of insights (feature 020): placement, age, gender; never the opt-in ones (impression_device, frequency_value). */
export const BREAKDOWN_VALUES = ["publisher_platform,platform_position", "age", "gender"] as const;

/**
 * Every call ADTsunami may make (specs 002 contracts/provider.md, 003 contracts/zernio-webhooks.md, 004 plan). Anything
 * else is refused before it is sent. `fixed`: query parameters that must be present with one of the listed exact values;
 * `limited`: query parameters that may be left out, and otherwise must have one of the listed values.
 */
const ROUTES: { service: Service; method: Method; path: RegExp; query: readonly string[]; fixed?: Record<string, readonly string[]>; limited?: Record<string, readonly string[]> }[] = [
  { service: "meta", method: "GET", path: /^\/debug_token$/, query: ["input_token"] },
  { service: "meta", method: "GET", path: /^\/me\/adaccounts$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  {
    service: "meta",
    method: "GET",
    path: /^\/act_\d{1,32}\/insights$/,
    query: ["fields", "level", "time_increment", "time_range", "filtering", "breakdowns", "limit", "after", "appsecret_proof"],
    limited: { breakdowns: BREAKDOWN_VALUES },
  },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/campaigns$/, query: ["fields", "effective_status", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/adsets$/, query: ["fields", "effective_status", "limit", "after", "appsecret_proof"], fixed: { fields: [ADSET_LIST_FIELDS] } },
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/ads$/, query: ["fields", "effective_status", "limit", "after", "appsecret_proof"], fixed: { fields: [AD_LIST_FIELDS] } },
  // Leads (feature 004): Pages with their tokens, their lead forms, the forms' leads, and one ad.
  { service: "meta", method: "GET", path: /^\/me\/accounts$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  // The Pages an ad account may advertise (feature 022): only their forms are ours to read and change.
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/promote_pages$/, query: ["fields", "limit", "after", "appsecret_proof"], fixed: { fields: ["id"] } },
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/leadgen_forms$/, query: ["fields", "limit", "after", "appsecret_proof"] },
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/leads$/, query: ["fields", "filtering", "limit", "after", "appsecret_proof"] },
  {
    service: "meta",
    method: "GET",
    path: /^\/\d{1,32}$/,
    query: ["fields", "thumbnail_width", "thumbnail_height", "appsecret_proof"],
    fixed: { fields: [AD_FIELDS, AD_PREVIEW_FIELDS, VIDEO_FIELDS, VIDEO_STATUS_FIELDS, CAMPAIGN_FIELDS, ADSET_FIELDS, AD_STATUS_FIELDS, ADSET_ADS_FIELDS, CAMPAIGN_SETUP_FIELDS, ADSET_SETUP_FIELDS, ADSET_JOIN_FIELDS, CAMPAIGN_EDIT_FIELDS, ADSET_EDIT_FIELDS, AD_EDIT_FIELDS, CAMPAIGN_TREE_FIELDS, ADSET_TREE_FIELDS, LIVE_FORM_FIELDS, PAGE_CHAT_FIELDS] },
  },
  // The pixels an ad for sales can be counted by (feature 022).
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/adspixels$/, query: ["fields", "limit", "after", "appsecret_proof"], fixed: { fields: [PIXEL_FIELDS] } },
  // Whom the ads of an account are shown to be for and paid by in the EU, which Meta wants before it takes an ad set there.
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}$/, query: ["fields", "appsecret_proof"], fixed: { fields: [DSA_FIELDS] } },
  { service: "meta", method: "GET", path: /^\/search$/, query: ["type", "location_types", "q", "limit", "locale", "appsecret_proof"], fixed: { type: ["adgeolocation"], location_types: [LOCATION_TYPES], locale: SEARCH_LOCALES } },
  // Ad previews (feature 008): Meta's own rendering of an ad, one format per call.
  { service: "meta", method: "GET", path: /^\/\d{1,32}\/previews$/, query: ["ad_format", "appsecret_proof"], fixed: { ad_format: PREVIEW_FORMATS } },
  { service: "zernio", method: "GET", path: /^\/auth\/verify$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/profiles$/, query: ["externalId", "limit"] },
  { service: "zernio", method: "POST", path: /^\/profiles$/, query: [] },
  { service: "zernio", method: "POST", path: /^\/connections$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/connections\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/accounts\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  // The logins on one of this deployment's profiles (recording a login whose return was lost).
  { service: "zernio", method: "GET", path: /^\/accounts$/, query: ["profileId", "limit"] },
  // Removing a Zernio login revokes it there too (not an ad object).
  { service: "zernio", method: "DELETE", path: /^\/accounts\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  // An ad account's currency as Zernio stores it, read before a budget change is converted to whole units.
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts$/, query: ["profileId", "connectionId", "platform", "limit", "cursor"] },
  // A query (read) of Meta insights through Zernio; POST because the query is a body.
  { service: "zernio", method: "POST", path: /^\/metrics\/platform-queries\/meta-ads$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/live-campaigns$/, query: ["connectionId", "status", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/live-ad-sets$/, query: ["connectionId", "status", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/ads$/, query: ["accountId", "limit", "cursor"] },
  // The team's stored leads, or one form's leads on a Page the login was granted (read live from Meta when Zernio stored none).
  { service: "zernio", method: "GET", path: /^\/leads$/, query: ["platform", "since", "until", "accountId", "pageId", "formId", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}$/, query: ["accountId", "include"], fixed: { include: ["details"] } },
  // Ad previews (feature 008): fresh media links and Meta's preview iframe, read through Zernio.
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/media$/, query: ["accountId"] },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/previews$/, query: ["accountId", "formats"], fixed: { formats: PREVIEW_FORMATS } },
  // Publishing (feature 015): Meta's rendering of a creative before it exists (reads, the Zernio one sent as POST), the
  // Pages and Instagram accounts an ad account can run as, a Page's lead forms, and the job that creates an ad.
  { service: "meta", method: "GET", path: /^\/act_\d{1,32}\/generatepreviews$/, query: ["creative", "ad_format", "appsecret_proof"], fixed: { ad_format: PREVIEW_FORMATS } },
  { service: "zernio", method: "POST", path: /^\/ad-accounts\/act_\d{1,32}\/previews$/, query: ["connectionId"] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/instagram-identities$/, query: ["connectionId"] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/dsa-defaults$/, query: ["connectionId"] },
  // The account's pixels (by Zernio's own id of the account), and whether a WhatsApp number is linked to a Page (feature 022).
  { service: "zernio", method: "GET", path: /^\/tracking\/tags$/, query: ["adAccountId", "connectionId", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/presets$/, query: ["connectionId", "pageId"] },
  { service: "zernio", method: "GET", path: /^\/accounts\/[A-Za-z0-9_-]{1,64}\/lead-forms$/, query: ["pageId", "limit", "cursor"] },
  { service: "zernio", method: "GET", path: /^\/lead-forms\/\d{1,32}$/, query: ["accountId", "pageId", "fields"], fixed: { fields: [LIVE_FORM_FIELDS] } },
  { service: "zernio", method: "GET", path: /^\/jobs\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/videos\/\d{1,32}$/, query: ["connectionId"] },
  // Campaign control (feature 014): live reads before a change and after it; the comparison (feature 016): setup.
  { service: "zernio", method: "GET", path: /^\/campaigns\/\d{1,32}$/, query: ["accountId", "fields"], fixed: { fields: [CAMPAIGN_FIELDS, CAMPAIGN_SETUP_FIELDS, CAMPAIGN_EDIT_FIELDS, CAMPAIGN_TREE_FIELDS] } },
  { service: "zernio", method: "GET", path: /^\/ad-sets\/\d{1,32}$/, query: ["accountId", "fields"], fixed: { fields: [ADSET_FIELDS, ADSET_SETUP_FIELDS, ADSET_JOIN_FIELDS, ADSET_EDIT_FIELDS, ADSET_TREE_FIELDS] } },
  { service: "zernio", method: "GET", path: /^\/ad-accounts\/act_\d{1,32}\/targeting\/search$/, query: ["connectionId", "dimension", "geoType", "q", "limit", "locale"], fixed: { dimension: ["geo"], geoType: ["all"], locale: SEARCH_LOCALES } },
  { service: "zernio", method: "GET", path: /^\/ads\/\d{1,32}\/live-status$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/creatives\/\d{1,32}$/, query: ["accountId", "fields"], fixed: { fields: [CREATIVE_EDIT_FIELDS] } },
  // Ads of other advertisers in Meta's Ad Library, with Zernio's own access (feature 031): one kind of search, nothing else of it.
  {
    service: "zernio",
    method: "GET",
    path: /^\/ad-library$/,
    query: ["platform", "includeMedia", "limit", "status", "countries", "mediaType", "languages", "q", "pageIds", "cursor"],
    fixed: { platform: ["meta"], includeMedia: ["true"], limit: ["25"], status: ["ACTIVE", "INACTIVE"], countries: [...LIBRARY_COUNTRIES, "ALL"] },
    limited: { mediaType: ["IMAGE", "VIDEO"] },
  },
  // This deployment's own webhook (feature 003).
  { service: "zernio", method: "GET", path: /^\/webhooks$/, query: ["limit", "cursor"] },
  { service: "zernio", method: "POST", path: /^\/webhooks$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "PATCH", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "DELETE", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/credentials$/, query: [] },
  { service: "zernio", method: "POST", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/tests$/, query: [] },
  { service: "zernio", method: "GET", path: /^\/webhooks\/[A-Za-z0-9_-]{1,64}\/deliveries$/, query: ["status", "limit"] },
];

export class ForbiddenCall extends Error {}

/** Throws unless the call is on the allow-list; exported for its own test. */
export function assertAllowed(service: Service, method: Method, path: string, query: Record<string, string>) {
  const route = ROUTES.find((r) => r.service === service && r.method === method && r.path.test(path));
  if (!route) throw new ForbiddenCall(`${method} ${service} ${path} is not an allowed call`);
  for (const key of Object.keys(query)) if (!route.query.includes(key)) throw new ForbiddenCall(`query parameter ${key} is not allowed on ${path}`);
  for (const [key, values] of Object.entries(route.fixed ?? {})) if (!values.includes(query[key])) throw new ForbiddenCall(`query parameter ${key} must be fixed on ${path}`);
  for (const [key, values] of Object.entries(route.limited ?? {})) if (key in query && !values.includes(query[key])) throw new ForbiddenCall(`query parameter ${key} must be fixed on ${path}`);
}

export const MEMBER_TIMEOUT_MS = 30_000;
export const WORKER_TIMEOUT_MS = 60_000;
const MAX_BODY = 20 * 1024 * 1024;

export type HttpResult =
  | { ok: true; status: number; body: unknown; headers: Headers }
  | { ok: false; error: "timeout" | "network" | "too_large" };

/** One request. Never logs; callers map failures to codes. `bearer` is the token or API key. */
export async function adsRequest(
  service: Service,
  method: Method,
  path: string,
  { bearer, query = {}, body, timeoutMs = MEMBER_TIMEOUT_MS, headers = {} }: { bearer: string; query?: Record<string, string>; body?: unknown; timeoutMs?: number; headers?: Record<string, string> },
): Promise<HttpResult> {
  assertAllowed(service, method, path, query);
  const url = new URL(base(service) + path);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return send(url, method, { ...headers, Authorization: `Bearer ${bearer}`, ...(body !== undefined && { "Content-Type": "application/json" }) }, body === undefined ? undefined : JSON.stringify(body), timeoutMs);
}

// ---- Changes to ad accounts (features 014, 015 and 022)

export type ChangeRow = Pick<typeof adChange.$inferSelect, "source" | "objectType" | "objectId" | "field" | "after" | "currency" | "idempotencyKey" | "adAccountId"> & { before?: string };
export type WriteRequest = { service: Service; method: Method; path: string; query?: Record<string, string>; body: Record<string, unknown>; headers: Record<string, string> };
/** What a `copy` row copies (its `before`): the source's name, its ad sets, and its ads with the ad set each is in. */
export type CopyPlan = { name: string; adsets: string[]; ads: [id: string, adsetId: string][] };
/** One write of a copy: the object to copy, the copied top object's name when the copy could not be given it, or its switch off when Zernio did not make it paused. */
export type CopyStep = { source: string } | "rename" | "pause";
/** What an edited ad needs before it is changed: its new picture in the account's library, and natively its new creative. */
export type AdEditStep = "image" | "creative";
/**
 * One write of a stored video on its way to an ad account's library. Meta takes it in parts within a session, as large as
 * it asks for; Zernio gives an address to put the file at (`file`), wants to hear that it is there, and then hands it to Meta.
 */
export type VideoStep =
  | { video: "start" }
  | { video: "part"; session: string; from: number; to: number }
  | { video: "finish"; session: string }
  | { video: "file"; at: string }
  | { video: "there"; upload: string }
  | { video: "add"; url: string };
/**
 * What a write needs besides its row: the native proof, the Zernio login it acts through, a stored image's bytes or a
 * stored video's file, the step of a copy, of an ad's edit or of a video, and what it made so far. `check`: Meta is only
 * asked, before the new picture and the new video exist there.
 */
export type WriteContext = { appsecretProof?: string; zernioAccountId?: string; image?: { bytes: Buffer; type: string }; video?: Blob; step?: CopyStep | AdEditStep | VideoStep; made?: Record<string, string> | null; check?: boolean };

const ZERNIO_OBJECTS = { campaign: "campaigns", adset: "ad-sets", ad: "ads" } as const;
const NATIVE_EDGES = { campaign: "campaigns", adset: "adsets", creative: "adcreatives", ad: "ads", image: "adimages" } as const;

/**
 * The one request a change makes, built from its row only: natively `POST /{id}` with exactly the field and the app
 * secret proof (status in Meta's capitals, budgets in Meta's offset units); through Zernio a `PATCH` of the object with
 * `status` or `budget` (whole units, Zernio's shape) and the dialog's key as `Idempotency-Key`. Feature 015: a create
 * sends the body stored in the row to the object's edge of the account (a form to its Page; an image with the stored
 * bytes), through Zernio with the publish step as its key (and its number, once Zernio said an earlier try left nothing),
 * so a retried step returns what it made; an ad that opens a
 * chat (`destinations`) has a call of its own there. Feature 022: a
 * removal sets `status` to DELETED or ARCHIVED natively and deletes the object through Zernio (no archive there, except of
 * a lead form, which Zernio's delete archives); an edit and a copy are built by `editRequest` and `copyRequest`.
 * Exported for its test.
 */
export function writeRequest(change: ChangeRow, context: WriteContext = {}): WriteRequest {
  const { appsecretProof = "", zernioAccountId = "", step, made } = context;
  if (change.field === "edit") return change.objectType === "ad" ? adEditRequest(change, context) : editRequest(change, appsecretProof);
  if (change.field === "copy") return copyRequest(change, appsecretProof, step === "rename" || step === "pause" || (typeof step === "object" && "source" in step) ? step : undefined, made ?? {});
  if (change.field === "create") {
    const fields = JSON.parse(change.after) as Record<string, unknown>;
    const account = `act_${change.adAccountId}`;
    if (change.objectType === "image") return imageRequest(change, context, fields.filename, change.objectId);
    if (change.objectType === "video") return videoRequest(change, context, String(fields.video));
    if (change.source === "native") {
      const meta = (path: string, body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path, body: { ...body, appsecret_proof: appsecretProof }, headers: {} });
      if (change.objectType === "form") {
        const { page_id: page, ...form } = fields;
        return meta(`/${page}/leadgen_forms`, form);
      }
      const request = meta(`/${account}/${NATIVE_EDGES[change.objectType as keyof typeof NATIVE_EDGES]}`, fields);
      // Its address also takes an edit's creative, which carries parts of a live ad; a new one has none.
      if (change.objectType === "creative" && !NATIVE_CREATES.creative.safeParse(request.body).success) throw new ForbiddenCall("a new creative is only what the publish builds");
      return request;
    }
    const zernio = (path: string, body: Record<string, unknown>, query?: Record<string, string>): WriteRequest => ({ service: "zernio", method: "POST", path, ...(query && { query }), body, headers: { "Idempotency-Key": change.objectId } });
    if (change.objectType === "form") return zernio(`/accounts/${zernioAccountId}/lead-forms`, fields);
    return zernio(`/ad-accounts/${account}/${"destinations" in fields ? "messaging-ads" : "ads"}`, fields, { connectionId: zernioAccountId });
  }
  if (change.field === "delete" && change.objectType === "form") {
    if (change.after !== "archived") throw new ForbiddenCall("a lead form is only archived");
    if (change.source === "native") return { service: "meta", method: "POST", path: `/${change.objectId}`, body: { status: "ARCHIVED", appsecret_proof: appsecretProof }, headers: {} };
    const { page_id } = JSON.parse(change.before ?? "{}") as { page_id: string };
    return { service: "zernio", method: "DELETE", path: `/lead-forms/${change.objectId}`, query: { accountId: zernioAccountId, pageId: page_id }, body: {}, headers: {} };
  }
  if (change.field === "delete") {
    if (change.source === "zernio" && change.after !== "deleted") throw new ForbiddenCall("Zernio cannot archive");
    return change.source === "native"
      ? { service: "meta", method: "POST", path: `/${change.objectId}`, body: { status: change.after === "archived" ? "ARCHIVED" : "DELETED", appsecret_proof: appsecretProof }, headers: {} }
      : { service: "zernio", method: "DELETE", path: `/${ZERNIO_OBJECTS[change.objectType as keyof typeof ZERNIO_OBJECTS]}/${change.objectId}`, body: {}, headers: {} };
  }
  const budget = change.field !== "status";
  if (change.source === "native") {
    return { service: "meta", method: "POST", path: `/${change.objectId}`, body: { [change.field]: budget ? change.after : change.after.toUpperCase(), appsecret_proof: appsecretProof }, headers: {} };
  }
  const body = budget
    ? { budget: { amount: Number(metaAmountToMajor(BigInt(change.after), change.currency ?? "")), type: change.field === "daily_budget" ? "daily" : "lifetime" } }
    : { status: change.after };
  return { service: "zernio", method: "PATCH", path: `/${ZERNIO_OBJECTS[change.objectType as keyof typeof ZERNIO_OBJECTS]}/${change.objectId}`, body, headers: { "Idempotency-Key": change.idempotencyKey } };
}

/** A stored picture's bytes into the ad account's image library. */
function imageRequest(change: ChangeRow, { appsecretProof = "", zernioAccountId = "", image }: WriteContext, filename: unknown, key: string): WriteRequest {
  const account = `act_${change.adAccountId}`;
  const bytes = image?.bytes.toString("base64") ?? "";
  return change.source === "native"
    ? { service: "meta", method: "POST", path: `/${account}/adimages`, body: { bytes, appsecret_proof: appsecretProof }, headers: {} }
    : { service: "zernio", method: "POST", path: `/ad-accounts/${account}/images`, query: { connectionId: zernioAccountId }, body: { imageBase64: `data:${image?.type ?? ""};base64,${bytes}`, filename }, headers: { "Idempotency-Key": key } };
}

/** One write of a stored video into the ad account's library; through Zernio the file itself goes to its storage (`adsWrite`). */
function videoRequest(change: ChangeRow, { appsecretProof = "", zernioAccountId = "", video, step }: WriteContext, id: string): WriteRequest {
  if (!video || typeof step !== "object" || !("video" in step)) throw new ForbiddenCall("a video goes in the steps of its upload, from the stored file");
  const account = `act_${change.adAccountId}`;
  const name = `adtsunami-${id.slice(0, 8)}`;
  if (change.source === "native") {
    const meta = (body: Record<string, unknown>): WriteRequest => ({ service: "meta", method: "POST", path: `/${account}/advideos`, body: { ...body, appsecret_proof: appsecretProof }, headers: {} });
    if (step.video === "start") return meta({ upload_phase: "start", file_size: String(video.size) });
    if (step.video === "part") return meta({ upload_phase: "transfer", upload_session_id: step.session, start_offset: String(step.from), video_file_chunk: video.slice(step.from, step.to) });
    if (step.video === "finish") return meta({ upload_phase: "finish", upload_session_id: step.session, title: name });
    throw new ForbiddenCall("Meta takes a video only in the parts of its own upload");
  }
  const zernio = (path: string, body: Record<string, unknown>, query?: Record<string, string>): WriteRequest => ({ service: "zernio", method: "POST", path, ...(query && { query }), body, headers: { "Idempotency-Key": `${change.idempotencyKey}-${step.video}` } });
  if (step.video === "start") return zernio("/media/uploads", { filename: `${name}.mp4`, contentType: "video/mp4", size: video.size });
  if (step.video === "there") return zernio(`/media/uploads/${step.upload}/complete`, {});
  if (step.video === "add") return zernio(`/ad-accounts/${account}/videos`, { videoUrl: step.url, name }, { connectionId: zernioAccountId });
  throw new ForbiddenCall("Zernio takes a video only through its own upload");
}

/**
 * One write of an ad's edit (feature 022). Meta's creatives never change, so natively the ad's own one, as the member
 * was shown it (the row's `before`), is made again with the row's changes and then set on the ad with a new name;
 * Zernio does both itself from the changed parts alone. A new picture goes to the account's library first. What an
 * earlier write of this row made is only taken from the row.
 */
function adEditRequest(change: ChangeRow, context: WriteContext): WriteRequest {
  const { appsecretProof: proof = "", step, made, check } = context;
  const { creative } = JSON.parse(change.before ?? "{}") as Recorded;
  const { name, ...content } = JSON.parse(change.after) as Recorded;
  const { picture, video } = content;
  const edited = Object.keys(content).length > 0;
  if (edited && !creative) throw new ForbiddenCall("an ad's content is edited only from the creative its member was shown");
  if (step === "image") {
    if (!picture || made?.image) throw new ForbiddenCall("an edit takes one picture, the one its member chose");
    return imageRequest(change, context, `adtsunami-${picture.slice(0, 8)}`, `${change.idempotencyKey}-image`);
  }
  if (change.source === "native") {
    if (step === "creative") {
      if (!edited || !creative || made?.creative || (picture && !made?.image && !check)) throw new ForbiddenCall("an edit makes one creative, with the picture this change uploaded");
      if (video && !made?.video && !check) throw new ForbiddenCall("an edit takes only the video that is in the account's library");
      const parts = Object.entries(rebuiltCreative(creative, content, made?.image, made?.video)).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]);
      // Meta takes at most 100 characters.
      const called = typeof creative.name === "string" && creative.name ? { name: creative.name.slice(0, 100) } : {};
      return { service: "meta", method: "POST", path: `/act_${change.adAccountId}/adcreatives`, body: { ...called, ...Object.fromEntries(parts), appsecret_proof: proof }, headers: {} };
    }
    if (edited && !made?.creative) throw new ForbiddenCall("only the creative this change made may be set on the ad");
    return { service: "meta", method: "POST", path: `/${change.objectId}`, body: { ...(name !== undefined && { name }), ...(edited && { creative: JSON.stringify({ creative_id: made?.creative }) }), appsecret_proof: proof }, headers: {} };
  }
  if (step || (picture && !made?.imageUrl) || (video && !made?.video)) throw new ForbiddenCall("Zernio makes the creative itself, with the picture this change uploaded or a video of the account's library");
  const { text, headline, description, button, link, form } = content;
  const parts = {
    ...(text !== undefined && { body: text }),
    ...(headline !== undefined && { headline }),
    // Zernio keeps what a request leaves out: a description that went away has to be named.
    ...(description !== undefined && { description: description ?? "" }),
    ...(button !== undefined && { callToAction: button }),
    ...(link !== undefined && { linkUrl: link }),
    ...(form && { leadGenFormId: form.id }),
    ...(picture && { imageUrl: made?.imageUrl }),
    ...(video && { videoId: made?.video }),
  };
  return { service: "zernio", method: "PATCH", path: `/ads/${change.objectId}`, body: { ...(name !== undefined && { name }), ...(edited && { creative: parts }) }, headers: { "Idempotency-Key": change.idempotencyKey } };
}

const POSITION_KEYS = [...Object.keys(PLACEMENTS), "whatsapp"].map((platform) => `${platform}_positions`);
/** A targeting spec without what an edit may change: the rest must be exactly what Meta had. */
function keptTargeting(targeting: Targeting = {}): string {
  const without = (value: unknown, keys: readonly string[]) => Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !keys.includes(key)));
  return canonical({
    ...without(targeting, ["age_min", "age_max", "age_range", "genders", "publisher_platforms", ...POSITION_KEYS]),
    geo_locations: without(targeting.geo_locations, Object.values(GEO_KEYS)),
    targeting_automation: without(targeting.targeting_automation, ["advantage_audience"]),
  });
}

/**
 * An edit (feature 022): only the settings its row changed, natively in Meta's units, through Zernio in whole units and
 * its own names. The targeting spec goes whole, and only with everything the form does not show as Meta had it.
 */
function editRequest(change: ChangeRow, proof: string): WriteRequest {
  const before = JSON.parse(change.before ?? "{}") as Recorded;
  const { name, start, end, bid, limitOnly, targeting } = JSON.parse(change.after) as Recorded;
  const adset = change.objectType === "adset";
  if (!adset && (start !== undefined || end !== undefined || targeting || limitOnly || (bid && bid.strategy !== "LOWEST_COST_WITHOUT_CAP"))) throw new ForbiddenCall("a campaign has no such setting to edit");
  if (targeting && keptTargeting(targeting) !== keptTargeting(before.targeting)) throw new ForbiddenCall("an edit may not touch targeting the form does not show");
  const seconds = (time: string) => String(Math.floor(Date.parse(time) / 1000));
  const floor = bid?.roas ? Math.round(Number(bid.roas) * 10_000) : null;
  const units = bid?.amount ? majorToMetaAmount(bid.amount, change.currency ?? "") : null;
  if (change.source === "native") {
    const body = {
      ...(name !== undefined && { name }),
      ...(start && { start_time: seconds(start) }),
      // Meta's way to say "no end".
      ...(end !== undefined && { end_time: end === null ? "0" : seconds(end) }),
      ...(bid && !limitOnly && { bid_strategy: bid.strategy }),
      ...(units !== null && { bid_amount: units.toString() }),
      ...(floor !== null ? { bid_constraints: JSON.stringify({ roas_average_floor: floor }) } : bid && before.bid?.roas ? { bid_constraints: "{}" } : {}),
      ...(targeting && { targeting: JSON.stringify(targeting) }),
    };
    return { service: "meta", method: "POST", path: `/${change.objectId}`, body: { ...body, appsecret_proof: proof }, headers: {} };
  }
  const iso = (time: string) => new Date(time).toISOString();
  const body = {
    ...(name !== undefined && { name }),
    ...(bid && !limitOnly && { bidStrategy: bid.strategy }),
    ...(units !== null && { bidAmount: Number(metaAmountToMajor(units, change.currency ?? "")) }),
    ...(floor !== null && { roasAverageFloor: floor / 10_000 }),
    ...((start || end !== undefined) && { platformSpecificData: { ...(start && { startDate: iso(start) }), ...(end !== undefined && { endDate: end && iso(end) }) } }),
    ...(targeting && { rawTargeting: targeting }),
    // Zernio changes only what a request names: a key that went away has to be named to go.
    ...(targeting && before.targeting?.publisher_platforms && !targeting.publisher_platforms ? { placements: null } : {}),
    ...(targeting && before.targeting?.genders && !targeting.genders ? { targeting: { gender: "all" } } : {}),
  };
  return { service: "zernio", method: "PATCH", path: `/${adset ? "ad-sets" : "campaigns"}/${change.objectId}`, body, headers: { "Idempotency-Key": change.idempotencyKey } };
}

const NO_RENAME = JSON.stringify({ rename_strategy: "NO_RENAME" });

/**
 * One write of a paused copy (feature 022). Natively one object at a time (Meta refuses a deep copy of three or more
 * objects in one call), only an object the row's plan names, and only into the copy this row made of its parent; Zernio
 * copies the whole object itself, by its documentation always paused; one that is not is paused afterwards, as is a name
 * set that is not the source's with an ending.
 */
function copyRequest(change: ChangeRow, proof: string, step: CopyStep | undefined, made: Record<string, string>): WriteRequest {
  const plan = JSON.parse(change.before ?? "{}") as CopyPlan;
  const type = change.objectType as keyof typeof ZERNIO_OBJECTS;
  // Zernio refuses a key that came with another request, so each write has its own.
  const headers: Record<string, string> = change.source === "zernio" ? { "Idempotency-Key": typeof step === "string" ? `${change.idempotencyKey}-${step}` : change.idempotencyKey } : {};
  if (step === "rename" || step === "pause") {
    const top = made[change.objectId];
    if (!top) throw new ForbiddenCall("only the copy this change made can be named or paused");
    if (change.source === "zernio") return { service: "zernio", method: "PATCH", path: `/${ZERNIO_OBJECTS[type]}/${top}`, body: step === "pause" ? { status: "paused" } : { name: change.after }, headers };
    if (step === "pause") throw new ForbiddenCall("Meta makes the copy paused itself");
    return { service: "meta", method: "POST", path: `/${top}`, body: { name: change.after, appsecret_proof: proof }, headers };
  }
  if (!step || made[step.source]) throw new ForbiddenCall("a copy is made once, one named object at a time");
  const { source } = step;
  if (change.source === "zernio") {
    if (source !== change.objectId) throw new ForbiddenCall("Zernio copies the whole object at once");
    const ending = copyEnding(plan.name, change.after);
    const rename = ending ? { renameStrategy: "ONLY_TOP_LEVEL_RENAME", renameSuffix: ending } : { renameStrategy: "NO_RENAME" };
    return { service: "zernio", method: "POST", path: `/${ZERNIO_OBJECTS[type]}/${source}/copies`, body: { ...(type !== "ad" && { deepCopy: true }), ...rename }, headers };
  }
  const ad = plan.ads.find(([id]) => id === source);
  const adset = plan.adsets.includes(source);
  const parent = ad ? { adset_id: made[ad[1]] } : adset ? { campaign_id: made[change.objectId] } : {};
  if (source !== change.objectId && !Object.values(parent)[0]) throw new ForbiddenCall("only what the member was shown is copied, into the copy of its parent");
  const shallow = ad || type === "ad" ? {} : { deep_copy: "false" };
  return { service: "meta", method: "POST", path: `/${source}/copies`, body: { status_option: "PAUSED", rename_options: NO_RENAME, ...shallow, ...parent, appsecret_proof: proof }, headers };
}

/** What a copy's name adds to the source's name ("" when it is another name): Zernio names a copy only by an ending. */
export const copyEnding = (source: string, name: string) => (name.startsWith(source) ? name.slice(source.length) : "");

type Check = (value: unknown) => boolean;
const metaStatus: Check = (v) => v === "ACTIVE" || v === "PAUSED";
const offsetUnits: Check = (v) => typeof v === "string" && /^[1-9]\d{0,17}$/.test(v);
const proof: Check = (v) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const zernioStatus: Check = (v) => v === "active" || v === "paused";
const zernioBudget: Check = (v) => {
  if (typeof v !== "object" || v === null) return false;
  const { amount, type, ...rest } = v as Record<string, unknown>;
  return Object.keys(rest).length === 0 && typeof amount === "number" && Number.isFinite(amount) && amount > 0 && (type === "daily" || type === "lifetime");
};

// The exact bodies of a publish (feature 015, for each goal since 022): every create is paused, for one goal, nothing else.
const metaId = z.string().regex(/^\d{1,32}$/);
const words = (max: number) => z.string().min(1).max(max);
const https = z.string().max(2000).refine(isHttpsUrl);
const jsonOf = (schema: z.ZodType) =>
  z.string().refine((value) => {
    try {
      return schema.safeParse(JSON.parse(value)).success;
    } catch {
      return false;
    }
  });
const signed = { appsecret_proof: z.string().regex(/^[0-9a-f]{64}$/) };
// A lead form (features 015 and 022), always whole: the questions, then only the parts it has. The generator's older
// plans may hold longer headlines than the form builder allows.
const formKey = z.string().regex(/^[\p{L}\p{M}\p{Nd}_]{1,80}$/u);
const questions = z
  .array(
    z.union([
      z.strictObject({ type: z.enum(Object.values(CONTACT_TYPES)) }),
      z.strictObject({ type: z.literal("CUSTOM"), key: formKey, label: words(FORM_LIMITS.question), options: z.array(z.strictObject({ key: formKey, value: words(FORM_LIMITS.option) })).min(1).max(FORM_LIMITS.options).optional() }),
    ]),
  )
  .min(1)
  .max(CONTACT_FIELDS.length + FORM_LIMITS.questions);
const heading = words(120);
const callable = z.string().regex(/^\+[1-9]\d{6,14}$/);
const country = z.string().regex(/^[A-Z]{2}$/);
const paragraph = { title: heading, style: z.literal("PARAGRAPH_STYLE"), content: z.array(words(FORM_LIMITS.text)).length(1) };
const nativeEnding = { title: heading, body: words(FORM_LIMITS.text).optional() };
const zernioEnding = { thankYouTitle: heading, thankYouBody: words(FORM_LIMITS.text).optional() };
const locale = z.enum(FORM_LOCALES);
// What a new ad set is optimised for: a lead on the ad's form, a click to a website, a pixel's event there, or a chat in one app.
const onPage = jsonOf(z.strictObject({ page_id: metaId }));
const ADSET_GOALS = [
  { optimization_goal: z.literal("LEAD_GENERATION"), destination_type: z.literal("ON_AD"), promoted_object: onPage },
  { optimization_goal: z.literal("LINK_CLICKS"), destination_type: z.literal("WEBSITE") },
  { optimization_goal: z.literal("OFFSITE_CONVERSIONS"), destination_type: z.literal("WEBSITE"), promoted_object: jsonOf(z.strictObject({ pixel_id: metaId, custom_event_type: z.enum(SALE_EVENTS) })) },
  { optimization_goal: z.literal("CONVERSATIONS"), destination_type: z.enum(Object.values(CHAT_APPS).map((app) => app.destination)), promoted_object: onPage },
];
const welcome = z.strictObject({
  type: z.literal("VISUAL_EDITOR"),
  version: z.literal(2),
  landing_screen_type: z.literal("welcome_message"),
  media_type: z.literal("text"),
  text_format: z.strictObject({
    customer_action_type: z.literal("ice_breakers"),
    message: z.strictObject({ text: words(CHAT_LIMITS.greeting), ice_breakers: z.array(z.strictObject({ title: words(CHAT_LIMITS.question.native) })).min(1).max(CHAT_LIMITS.questions) }),
  }),
});
const imageHash = z.string().regex(/^[0-9a-f]{16,64}$/);
const linkPost = { image_hash: imageHash, message: words(3000), name: words(255), description: words(255).optional() };
// The post of a new ad: its button opens a form, the ad's own link, or a chat in one app with that app's button.
const newPost = z.union([
  z.strictObject({ ...linkPost, link: https, call_to_action: z.strictObject({ type: z.enum(LEAD_CTAS), value: z.strictObject({ lead_gen_form_id: metaId }) }) }),
  z.strictObject({ ...linkPost, link: https, call_to_action: z.strictObject({ type: z.enum(LINK_CTAS), value: z.strictObject({ link: https }) }) }).refine((post) => post.call_to_action.value.link === post.link),
  ...Object.values(CHAT_APPS).map(({ cta, destination }) =>
    z.strictObject({ ...linkPost, link: https, page_welcome_message: jsonOf(welcome).optional(), call_to_action: z.strictObject({ type: z.literal(cta), value: z.strictObject({ app_destination: z.literal(destination) }) }) }),
  ),
]);
// The same with a video: Meta keeps where the button leads in the button alone, and its cover is a picture of the library.
const videoPost = { video_id: metaId, image_hash: imageHash, message: words(3000), title: words(255), link_description: words(255).optional() };
const newVideoPost = z.union([
  z.strictObject({ ...videoPost, call_to_action: z.strictObject({ type: z.enum(LEAD_CTAS), value: z.strictObject({ link: z.literal(LEAD_LINK), lead_gen_form_id: metaId }) }) }),
  z.strictObject({ ...videoPost, call_to_action: z.strictObject({ type: z.enum(LINK_CTAS), value: z.strictObject({ link: https }) }) }),
  ...Object.values(CHAT_APPS).map(({ cta, destination }) =>
    z.strictObject({ ...videoPost, page_welcome_message: jsonOf(welcome).optional(), call_to_action: z.strictObject({ type: z.literal(cta), value: z.strictObject({ app_destination: z.literal(destination) }) }) }),
  ),
]);
/** The post of an ad whose button leads to a site, not to a form or a chat. */
const siteButton = z.object({ call_to_action: z.object({ value: z.strictObject({ link: https }) }) });
const sitePost = jsonOf(z.union([z.object({ link_data: siteButton }), z.object({ video_data: siteButton })]));
const fileSize = z.string().refine((size) => /^[1-9]\d{0,9}$/.test(size) && Number(size) <= MAX_VIDEO_BYTES);
/** A stored video into an ad account's library: Meta's upload in parts (`advideos`, reference v27). */
const NATIVE_VIDEO = [
  z.strictObject({ upload_phase: z.literal("start"), file_size: fileSize, ...signed }),
  z.strictObject({
    upload_phase: z.literal("transfer"),
    upload_session_id: metaId,
    start_offset: z.string().regex(/^(0|[1-9]\d{0,9})$/),
    video_file_chunk: z.instanceof(Blob).refine((part) => part.size > 0 && part.size <= MAX_VIDEO_BYTES),
    ...signed,
  }),
  z.strictObject({ upload_phase: z.literal("finish"), upload_session_id: metaId, title: words(60), ...signed }),
];
const NATIVE_CREATES = {
  campaign: z.strictObject({ name: words(255), objective: z.enum(GOALS.map((goal) => OBJECTIVES[goal][0])), status: z.literal("PAUSED"), special_ad_categories: z.literal("[]"), is_adset_budget_sharing_enabled: z.literal("false"), ...signed }),
  adset: z.union(
    ADSET_GOALS.map((goal) =>
      z.strictObject({
        name: words(255),
        campaign_id: metaId,
        daily_budget: z.string().regex(/^[1-9]\d{0,17}$/),
        billing_event: z.literal("IMPRESSIONS"),
        ...goal,
        bid_strategy: z.literal("LOWEST_COST_WITHOUT_CAP"),
        targeting: jsonOf(
          z.strictObject({
            geo_locations: z.strictObject({ countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25) }),
            age_min: z.number().int().min(18).max(65),
            age_max: z.number().int().min(18).max(65),
            targeting_automation: z.strictObject({ advantage_audience: z.literal(0) }),
          }),
        ),
        start_time: z.string().regex(/^\d{9,11}$/),
        status: z.literal("PAUSED"),
        ...signed,
      }),
    ),
  ),
  image: z.strictObject({ bytes: z.base64().min(4), ...signed }),
  form: z.strictObject({
    name: words(FORM_LIMITS.name),
    questions: jsonOf(questions),
    privacy_policy: jsonOf(z.strictObject({ url: https, link_text: words(FORM_LIMITS.linkText) })),
    follow_up_action_url: https.optional(),
    context_card: jsonOf(z.strictObject(paragraph)).optional(),
    custom_disclaimer: jsonOf(
      z.strictObject({
        title: heading,
        body: z.strictObject({ text: words(FORM_LIMITS.notice) }),
        checkboxes: z.array(z.strictObject({ key: formKey, text: words(FORM_LIMITS.consent), is_required: z.boolean(), is_checked_by_default: z.literal(false) })).min(1).max(FORM_LIMITS.consents),
      }),
    ).optional(),
    thank_you_page: jsonOf(
      z.union([
        z.strictObject({ ...nativeEnding, button_type: z.literal("VIEW_WEBSITE"), button_text: words(FORM_LIMITS.button), website_url: https }),
        z.strictObject({ ...nativeEnding, button_type: z.literal("CALL_BUSINESS"), button_text: words(FORM_LIMITS.button), business_phone_number: callable, country_code: country }),
        z.strictObject({ ...nativeEnding, button_type: z.literal("NONE") }),
      ]),
    ),
    locale,
    is_optimized_for_quality: z.enum(["true", "false"]),
    ...signed,
  }),
  creative: z
    .strictObject({
      name: words(255),
      object_story_spec: jsonOf(
        z.union([
          z
            .strictObject({ page_id: metaId, instagram_user_id: metaId.optional(), link_data: newPost })
            // Whoever taps a chat's button lands in the app; whoever taps the post must not land anywhere else.
            .refine(({ page_id: page, link_data: post }) => Object.values(CHAT_APPS).every(({ cta, link }) => post.call_to_action.type !== cta || post.link === link(page))),
          z.strictObject({ page_id: metaId, instagram_user_id: metaId.optional(), video_data: newVideoPost }),
        ]),
      ),
      url_tags: nativeTagsShape.optional(),
      ...signed,
    })
    .refine(({ url_tags, object_story_spec: story }) => url_tags === undefined || sitePost.safeParse(story).success),
  ad: z.strictObject({ name: words(255), adset_id: metaId, creative: jsonOf(z.strictObject({ creative_id: metaId })), status: z.literal("PAUSED"), ...signed }),
};
/** What every ad Zernio makes in one job has of its own, besides what it shows (`ZERNIO_MEDIA`). */
const zernioAd = {
  name: words(255),
  status: z.literal("PAUSED"),
  body: words(3000),
  headline: words(255),
  description: words(255).optional(),
  pageId: metaId,
  instagramAccountId: metaId.optional(),
};
/** An ad with a new ad set, in a new or an existing campaign, never both. */
const zernioJob = {
  ...zernioAd,
  campaignName: words(255).optional(),
  existingCampaignId: metaId.optional(),
  adSetName: words(255),
  budgetAmount: z.number().positive().finite(),
  budgetType: z.literal("daily"),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(25),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  startDate: z.iso.datetime(),
};
/** An ad for an existing ad set, which has its own campaign, budget, audience, dates and goal: naming any of them is refused. */
const zernioJoin = { ...zernioAd, adSetId: metaId };
const chatAd = {
  destinations: z.array(z.enum(Object.keys(CHAT_APPS) as [ChatApp, ...ChatApp[]])).length(1),
  welcomeMessage: z
    .strictObject({ text: words(CHAT_LIMITS.greeting), quickReplies: z.array(z.strictObject({ title: words(CHAT_LIMITS.question.zernio), payload: words(CHAT_LIMITS.question.zernio) })).min(1).max(CHAT_LIMITS.questions) })
    .optional(),
};
const tracking = z.strictObject({ urlTags: zernioTagsShape }).optional();
const oneCampaign = (body: { campaignName?: string; existingCampaignId?: string }) => (body.campaignName === undefined) !== (body.existingCampaignId === undefined);
/** What it shows: a picture, or a video of the account's library with its cover. */
const ZERNIO_MEDIA = [{ imageUrl: https }, { video: z.strictObject({ id: metaId, thumbnailUrl: https }) }];
const ZERNIO_CREATES = {
  image: z.strictObject({ imageBase64: z.string().max(4_485_000).regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/), filename: words(255) }),
  form: z.union(
    [
      { thankYouButtonType: z.literal("VIEW_WEBSITE"), thankYouButtonText: words(FORM_LIMITS.button), thankYouWebsiteUrl: https },
      { thankYouButtonType: z.literal("CALL_BUSINESS"), thankYouButtonText: words(FORM_LIMITS.button), businessPhoneNumber: callable, countryCode: country },
      { thankYouButtonType: z.literal("NONE") },
    ].map((button) =>
      z.strictObject({
        platform: z.literal("meta"),
        name: words(FORM_LIMITS.name),
        pageId: metaId,
        privacyPolicyUrl: https,
        privacyPolicyLinkText: words(FORM_LIMITS.linkText),
        questions,
        locale,
        contextCard: z.strictObject(paragraph).optional(),
        customDisclaimer: z
          .strictObject({
            title: heading,
            body: words(FORM_LIMITS.notice),
            checkboxes: z.array(z.strictObject({ key: formKey, text: words(FORM_LIMITS.consent), isRequired: z.boolean(), isCheckedByDefault: z.literal(false) })).min(1).max(FORM_LIMITS.consents),
          })
          .optional(),
        ...zernioEnding,
        ...button,
        isOptimizedForQuality: z.boolean(),
      }),
    ),
  ),
  ad: z
    .union(
      ZERNIO_MEDIA.flatMap((media) => [
        z.strictObject({ ...zernioJob, ...media, goal: z.literal("lead_generation"), callToAction: z.enum(LEAD_CTAS), linkUrl: https, leadGenFormId: metaId }),
        z.strictObject({ ...zernioJob, ...media, goal: z.literal("traffic"), callToAction: z.enum(LINK_CTAS), linkUrl: https, tracking }),
        z.strictObject({ ...zernioJob, ...media, goal: z.literal("conversions"), callToAction: z.enum(LINK_CTAS), linkUrl: https, tracking, promotedObject: z.strictObject({ pixelId: metaId, customEventType: z.enum(SALE_EVENTS) }) }),
      ]),
    )
    .refine(oneCampaign),
  messagingAd: z.union(ZERNIO_MEDIA.map((media) => z.strictObject({ ...zernioJob, ...media, ...chatAd }))).refine(oneCampaign),
  joiningAd: z.union(
    ZERNIO_MEDIA.flatMap((media) => [
      z.strictObject({ ...zernioJoin, ...media, callToAction: z.enum(LEAD_CTAS), linkUrl: https, leadGenFormId: metaId }),
      z.strictObject({ ...zernioJoin, ...media, callToAction: z.enum(LINK_CTAS), linkUrl: https, tracking }),
    ]),
  ),
  joiningMessagingAd: z.union(ZERNIO_MEDIA.map((media) => z.strictObject({ ...zernioJoin, ...media, ...chatAd }))),
  upload: z.strictObject({ filename: z.string().regex(/^adtsunami-[0-9a-f]{8}\.mp4$/), contentType: z.literal("video/mp4"), size: z.number().int().min(1).max(MAX_VIDEO_BYTES) }),
  video: z.strictObject({ videoUrl: https, name: words(60) }),
};
// The exact bodies of an edit (feature 022): at least one of the settings the form has, every value bounded.
const geoEntry = z.looseObject({ key: z.union([words(64), z.number().int()]), radius: z.number().min(0).max(100).optional(), distance_unit: z.enum(["mile", "kilometer"]).optional() });
const positions = z.array(z.string().regex(/^[a-z_]{2,40}$/)).min(1).max(20).optional();
const targetingSpec = z
  .looseObject({
    geo_locations: z.looseObject({ countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(300).optional(), regions: z.array(geoEntry).max(200).optional(), cities: z.array(geoEntry).max(250).optional(), zips: z.array(geoEntry).max(2500).optional() }).optional(),
    age_min: z.number().int().min(13).max(65).optional(),
    age_max: z.number().int().min(13).max(65).optional(),
    genders: z.array(z.number().int().min(0).max(2)).max(3).optional(),
    targeting_automation: z.looseObject({ advantage_audience: z.union([z.literal(0), z.literal(1)]).optional() }).optional(),
    publisher_platforms: positions,
    ...Object.fromEntries(POSITION_KEYS.map((key) => [key, positions])),
  })
  .refine((spec) => JSON.stringify(spec).length <= MAX_TARGETING && Object.keys(spec).every((key) => /^[a-z_]{1,64}$/.test(key)));
const bidStrategy = z.enum(BID_STRATEGIES);
const notEmpty = (body: object) => Object.keys(body).some((key) => key !== "appsecret_proof");
const NATIVE_EDIT = z
  .strictObject({
    name: words(255).optional(),
    start_time: z.string().regex(/^\d{9,11}$/).optional(),
    end_time: z.string().regex(/^(0|\d{9,11})$/).optional(),
    bid_strategy: bidStrategy.optional(),
    bid_amount: z.string().regex(/^[1-9]\d{0,17}$/).optional(),
    bid_constraints: jsonOf(z.strictObject({ roas_average_floor: z.number().int().min(100).max(10_000_000).optional() })).optional(),
    targeting: jsonOf(targetingSpec).optional(),
    ...signed,
  })
  .refine(notEmpty);
const ZERNIO_CAMPAIGN_EDIT = z.strictObject({ name: words(255).optional(), bidStrategy: z.literal("LOWEST_COST_WITHOUT_CAP").optional() }).refine(notEmpty);
const ZERNIO_ADSET_EDIT = z
  .strictObject({
    name: words(255).optional(),
    bidStrategy: bidStrategy.optional(),
    bidAmount: z.number().positive().max(1e15).optional(),
    roasAverageFloor: z.number().min(0.01).max(1000).optional(),
    platformSpecificData: z.strictObject({ startDate: z.iso.datetime().optional(), endDate: z.iso.datetime().nullable().optional() }).refine(notEmpty).optional(),
    rawTargeting: targetingSpec.optional(),
    placements: z.null().optional(),
    targeting: z.strictObject({ gender: z.literal("all") }).optional(),
  })
  .refine(notEmpty);
// The exact bodies of an ad's edit (feature 022): the story of a link or video ad with only the keys Meta documents for
// it, the parts carried along by name, then the ad with that creative. What the form does not show is Meta's own value.
const carried = z.unknown().optional();
const storyData = (keys: readonly string[], texts: readonly string[]) =>
  z.strictObject({
    ...Object.fromEntries(keys.map((key) => [key, carried])),
    ...Object.fromEntries(texts.map((key) => [key, z.string().max(20_000).optional()])),
    link: z.string().max(4000).optional(),
    image_hash: z.string().regex(/^[0-9a-f]{16,64}$/).optional(),
    call_to_action: z.strictObject({ type: z.string().regex(/^[A-Z_]{2,50}$/), value: z.record(z.string(), z.unknown()).optional() }).optional(),
    child_attachments: z.array(z.record(z.string(), z.unknown())).max(10).optional(),
  });
const adStory = z
  .strictObject({ page_id: metaId, instagram_user_id: metaId.optional(), link_data: storyData(LINK_KEYS, ["message", "name", "description"]).optional(), video_data: storyData(VIDEO_KEYS, ["message", "title", "link_description"]).optional() })
  .refine((story) => (story.link_data === undefined) !== (story.video_data === undefined));
const NATIVE_AD_CREATIVE = z
  .strictObject({
    name: words(100).optional(),
    object_story_spec: jsonOf(adStory),
    ...Object.fromEntries(KEPT_SPECS.map((key) => [key, jsonOf(z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())])).optional()])),
    // Ids, switches (`true`), a category and texts, each Meta's own.
    ...Object.fromEntries(KEPT_VALUES.map((key) => [key, words(20_000).optional()])),
    ...signed,
  })
  .refine((body) => JSON.stringify(body).length <= 2 * MAX_TARGETING);
const NATIVE_AD_EDIT = z.strictObject({ name: words(255).optional(), creative: jsonOf(z.strictObject({ creative_id: metaId })).optional(), ...signed }).refine(notEmpty);
const ZERNIO_AD_EDIT = z
  .strictObject({
    name: words(255).optional(),
    creative: z
      .strictObject({
        body: words(MAX_CONTENT.text).optional(),
        headline: words(MAX_CONTENT.headline).optional(),
        description: z.string().max(MAX_CONTENT.description).optional(),
        callToAction: z.string().regex(/^[A-Z_]{2,50}$/).optional(),
        linkUrl: https.optional(),
        leadGenFormId: metaId.optional(),
        imageUrl: https.optional(),
        videoId: metaId.optional(),
      })
      .refine(notEmpty)
      .optional(),
  })
  .refine(notEmpty);
// The exact bodies of a copy (feature 022): natively paused and shallow; Zernio's copies are always paused.
const copied = { status_option: z.literal("PAUSED"), rename_options: z.literal(NO_RENAME), ...signed };
const NATIVE_COPIES = [z.strictObject({ ...copied, deep_copy: z.literal("false"), campaign_id: metaId.optional() }), z.strictObject({ ...copied, adset_id: metaId.optional() })];
const zernioNames = [{ renameStrategy: z.literal("NO_RENAME") }, { renameStrategy: z.literal("ONLY_TOP_LEVEL_RENAME"), renameSuffix: words(200) }];
const zernioLogin: Check = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);

/**
 * Every change ADTsunami may make to an ad account, and the exact bodies each may carry (nothing else is ever sent):
 * a status (active or paused) of a campaign, ad set or ad, or the daily or lifetime budget of a campaign or ad set
 * (feature 014); a paused ad for one goal with its campaign, ad set, creative, image and form (feature 015); a member's edit,
 * paused copy (and the copy's name), archiving or deletion of a campaign, ad set or ad, and the picture and creative an
 * edited ad gets, a lead form's creation or archiving, and a stored video into an ad account's library (feature 022). A body is either exact fields with their checks or an exact schema.
 */
const WRITE_ROUTES: { service: Service; method: Method; path: RegExp; query?: Record<string, Check>; bodies: (Record<string, Check> | z.ZodType)[] }[] = [
  {
    service: "meta",
    method: "POST",
    path: /^\/\d{1,32}$/,
    bodies: [
      { status: metaStatus, appsecret_proof: proof },
      { daily_budget: offsetUnits, appsecret_proof: proof },
      { lifetime_budget: offsetUnits, appsecret_proof: proof },
      { status: (v) => v === "DELETED" || v === "ARCHIVED", appsecret_proof: proof },
      NATIVE_EDIT,
      NATIVE_AD_EDIT,
    ],
  },
  { service: "meta", method: "POST", path: /^\/\d{1,32}\/copies$/, bodies: NATIVE_COPIES },
  { service: "zernio", method: "PATCH", path: /^\/campaigns\/\d{1,32}$/, bodies: [{ status: zernioStatus }, { budget: zernioBudget }, ZERNIO_CAMPAIGN_EDIT] },
  { service: "zernio", method: "PATCH", path: /^\/ad-sets\/\d{1,32}$/, bodies: [{ status: zernioStatus }, { budget: zernioBudget }, ZERNIO_ADSET_EDIT] },
  { service: "zernio", method: "PATCH", path: /^\/ads\/\d{1,32}$/, bodies: [{ status: zernioStatus }, ZERNIO_AD_EDIT] },
  { service: "zernio", method: "POST", path: /^\/(campaigns|ad-sets)\/\d{1,32}\/copies$/, bodies: zernioNames.map((names) => z.strictObject({ deepCopy: z.literal(true), ...names })) },
  { service: "zernio", method: "POST", path: /^\/ads\/\d{1,32}\/copies$/, bodies: zernioNames.map((names) => z.strictObject(names)) },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/campaigns$/, bodies: [NATIVE_CREATES.campaign] },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/adsets$/, bodies: [NATIVE_CREATES.adset] },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/adimages$/, bodies: [NATIVE_CREATES.image] },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/advideos$/, bodies: NATIVE_VIDEO },
  { service: "meta", method: "POST", path: /^\/\d{1,32}\/leadgen_forms$/, bodies: [NATIVE_CREATES.form] },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/adcreatives$/, bodies: [NATIVE_CREATES.creative, NATIVE_AD_CREATIVE] },
  { service: "meta", method: "POST", path: /^\/act_\d{1,32}\/ads$/, bodies: [NATIVE_CREATES.ad] },
  { service: "zernio", method: "POST", path: /^\/ad-accounts\/act_\d{1,32}\/images$/, query: { connectionId: zernioLogin }, bodies: [ZERNIO_CREATES.image] },
  // An own video: Zernio's upload of a file, then the job that puts it into the ad account's library.
  { service: "zernio", method: "POST", path: /^\/media\/uploads$/, bodies: [ZERNIO_CREATES.upload] },
  { service: "zernio", method: "POST", path: /^\/media\/uploads\/[A-Za-z0-9_-]{1,64}\/complete$/, bodies: [{}] },
  { service: "zernio", method: "POST", path: /^\/ad-accounts\/act_\d{1,32}\/videos$/, query: { connectionId: zernioLogin }, bodies: [ZERNIO_CREATES.video] },
  { service: "zernio", method: "POST", path: /^\/accounts\/[A-Za-z0-9_-]{1,64}\/lead-forms$/, bodies: [ZERNIO_CREATES.form] },
  { service: "zernio", method: "POST", path: /^\/ad-accounts\/act_\d{1,32}\/ads$/, query: { connectionId: zernioLogin }, bodies: [ZERNIO_CREATES.ad, ZERNIO_CREATES.joiningAd] },
  { service: "zernio", method: "POST", path: /^\/ad-accounts\/act_\d{1,32}\/messaging-ads$/, query: { connectionId: zernioLogin }, bodies: [ZERNIO_CREATES.messagingAd, ZERNIO_CREATES.joiningMessagingAd] },
  { service: "zernio", method: "DELETE", path: /^\/(campaigns|ad-sets|ads)\/\d{1,32}$/, bodies: [{}] },
  { service: "zernio", method: "DELETE", path: /^\/lead-forms\/\d{1,32}$/, query: { accountId: zernioLogin, pageId: (v) => metaId.safeParse(v).success }, bodies: [{}] },
];

export type WriteAuth = { bearer: string; appsecretProof?: string };

/** Throws unless the change request is on `WRITE_ROUTES` with one of its exact bodies; exported for its own test. */
export function assertWriteAllowed({ service, method, path, query = {}, body }: WriteRequest) {
  const route = WRITE_ROUTES.find((r) => r.service === service && r.method === method && r.path.test(path));
  if (!route) throw new ForbiddenCall(`${method} ${service} ${path} is not an allowed change`);
  for (const [key, value] of Object.entries(query)) if (!route.query?.[key]?.(value)) throw new ForbiddenCall(`query parameter ${key} is not allowed on ${path}`);
  const keys = Object.keys(body).sort().join();
  const fits = route.bodies.some((shape) =>
    shape instanceof z.ZodType ? shape.safeParse(body).success : Object.keys(shape).sort().join() === keys && Object.entries(shape).every(([key, check]) => check(body[key])),
  );
  if (!fits) throw new ForbiddenCall(`the body of ${method} ${service} ${path} is not an allowed change`);
}

// A pending change older than this was interrupted: it is never written any more. A video's file takes longer than any
// other write (`ad-video-library.ts`), so its parts may still go for a while.
const CONFIRMED_FOR = "5 minutes";
const VIDEO_CONFIRMED_FOR = "10 minutes";

const STORAGE_HOSTS = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.r2\.cloudflarestorage\.com$/;
/** Whether a stored video may be sent to an address Zernio gave for it: https on the storage its documentation names; with the test hook, that host. */
export function isStorageUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.username || url.password) return false;
  if (url.protocol === "https:" && !url.port && STORAGE_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && url.hostname === env.ADS_TEST_HOST && (url.protocol === "http:" || url.protocol === "https:");
}

/**
 * Sends the one write of a confirmed change (features 014, 015 and 022): `changeId` must name an `ad_change` row that is
 * still pending and was confirmed in the last 5 minutes (a video's: 10); the request is built from that row (with its
 * connection's Zernio login and the stored picture or video it names) and checked against `WRITE_ROUTES`. A delete
 * must name an object a publish created, or be the removal its member was shown under the row's own key. A copy is
 * several writes, and so are an ad's edit and a video: `step` says which one, and the row says whether it may still be made.
 * `appsecretProof`: the native proof for `bearer`.
 */
export async function adsWrite(changeId: string, { bearer, appsecretProof, step }: WriteAuth & { step?: CopyStep | AdEditStep | VideoStep }, timeoutMs = MEMBER_TIMEOUT_MS): Promise<HttpResult> {
  const [change] = await db
    .select()
    .from(adChange)
    .where(and(sql`${adChange.id}::text = ${changeId}`, eq(adChange.state, "pending"), sql`${adChange.requestedAt} > now() - case ${adChange.objectType} when 'video' then ${VIDEO_CONFIRMED_FOR}::interval else ${CONFIRMED_FOR}::interval end`));
  if (!change) throw new ForbiddenCall("a change to an ad account needs a confirmed change that is still pending");
  if (change.field === "delete") {
    if (change.objectType !== "form" && change.before !== "paused") throw new ForbiddenCall("only a paused object may be removed");
    const [created] = await db
      .select({ id: adPublish.id })
      .from(adPublish)
      .where(and(eq(adPublish.adAccountId, change.adAccountId), sql`${adPublish.progress} -> ${change.objectType}::text ->> 'id' = ${change.objectId}`));
    const [shown] = await db
      .select({ key: changePreview.key })
      .from(changePreview)
      .where(
        and(
          sql`${changePreview.key}::text = ${change.idempotencyKey}`,
          eq(changePreview.field, "delete"),
          eq(changePreview.memberId, change.requestedBy ?? ""),
          eq(changePreview.objectType, change.objectType),
          eq(changePreview.objectId, change.objectId),
        ),
      );
    if (!shown && !(created && change.after === "deleted")) throw new ForbiddenCall("only an object a publish created, or one its member was shown, may be removed");
  }
  const context: WriteContext = { appsecretProof, step, made: change.made };
  if (change.source === "zernio" && (change.field === "create" || change.objectType === "form" || step === "image")) {
    const [login] = await db.select({ id: metaConnection.zernioAccountId }).from(metaConnection).where(eq(metaConnection.id, change.connectionId));
    context.zernioAccountId = login?.id ?? "";
  }
  if (step === "image" || (change.field === "create" && change.objectType === "image")) {
    const { image, picture } = JSON.parse(change.after) as Record<string, unknown>;
    const imageId = z.uuid().parse(step === "image" ? picture : image);
    const [stored] = await db.select({ bytes: adImage.image, type: adImage.imageType }).from(adImage).where(and(eq(adImage.id, imageId), eq(adImage.status, "done")));
    if (stored?.bytes && stored.type) context.image = { bytes: stored.bytes, type: stored.type };
  }
  if (change.field === "create" && change.objectType === "video") {
    context.video = (await videoBlob(z.uuid().parse((JSON.parse(change.after) as Record<string, unknown>).video))) ?? undefined;
    // The address holds its own permission: our key does not go there.
    if (context.video && change.source === "zernio" && typeof step === "object" && "video" in step && step.video === "file") {
      if (!isStorageUrl(step.at)) throw new ForbiddenCall("a video goes only to Zernio's own storage");
      return send(new URL(step.at), "PUT", { "Content-Type": context.video.type }, context.video, timeoutMs);
    }
  }
  const request = writeRequest(change, context);
  assertWriteAllowed(request);
  return dispatch(request, bearer, timeoutMs);
}

/**
 * Asks Meta whether it would take an edit, without making it (feature 022): the body `adsWrite` would send, always with
 * Meta's `validate_only`, or on Zernio's validations path, which never applies. `step`: the new creative of an ad's
 * edit. Null when nothing can check it (Zernio has no check for a campaign's edit).
 */
export async function validateEdit(change: ChangeRow, { bearer, appsecretProof, step }: WriteAuth & { step?: "creative" }, timeoutMs = MEMBER_TIMEOUT_MS): Promise<HttpResult | null> {
  if (change.field !== "edit") throw new ForbiddenCall("only an edit can be checked");
  const request = writeRequest(change, { appsecretProof, step, check: true });
  assertWriteAllowed(request);
  if (request.service === "meta") return dispatch({ ...request, body: { ...request.body, execution_options: '["validate_only"]' } }, bearer, timeoutMs);
  if (change.objectType === "campaign") return null;
  return dispatch({ ...request, method: "POST", path: `${request.path}/validations`, headers: {} }, bearer, timeoutMs);
}

function dispatch(request: WriteRequest, bearer: string, timeoutMs: number): Promise<HttpResult> {
  const url = new URL(base(request.service) + request.path);
  for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, value);
  const headers = { ...request.headers, Authorization: `Bearer ${bearer}` };
  const { body } = request;
  if (Object.keys(body).length === 0) return send(url, request.method, headers, undefined, timeoutMs);
  if (request.service === "zernio") return send(url, request.method, { ...headers, "Content-Type": "application/json" }, JSON.stringify(body), timeoutMs);
  if (Object.values(body).some((value) => value instanceof Blob)) {
    const parts = new FormData();
    for (const [key, value] of Object.entries(body)) parts.set(key, value as string | Blob);
    // Its boundary makes the type.
    return send(url, request.method, headers, parts, timeoutMs);
  }
  return send(url, request.method, { ...headers, "Content-Type": "application/x-www-form-urlencoded" }, new URLSearchParams(body as Record<string, string>).toString(), timeoutMs);
}

async function send(url: URL, method: Method | "PUT", headers: Record<string, string>, body: string | Blob | FormData | undefined, timeoutMs: number): Promise<HttpResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { Accept: "application/json", ...headers },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    return { ok: false, error: error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network" };
  }
  if (Number(response.headers.get("content-length") ?? 0) > MAX_BODY) return { ok: false, error: "too_large" };
  const read = await readCapped(response, MAX_BODY);
  const text = read && read.toString("utf8");
  if (text === null) return { ok: false, error: "network" };
  if (text === false) return { ok: false, error: "too_large" };
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { ok: true, status: response.status, body: parsed, headers: response.headers };
}

const MIN_WAIT_MS = 5 * 60_000;
const MAX_WAIT_MS = 24 * 60 * 60_000;

/** A pause of `ms` from `now`, kept between 5 minutes and 24 hours; NaN becomes 15 minutes. */
export function waitFor(ms: number, now = Date.now()) {
  const safe = Number.isFinite(ms) ? Math.min(Math.max(ms, MIN_WAIT_MS), MAX_WAIT_MS) : 15 * 60_000;
  return new Date(now + safe);
}

const THUMBNAIL_HOSTS = /(^|\.)(fbcdn\.net|facebook\.com)$/;
const THUMBNAIL_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;
export type ThumbnailType = (typeof THUMBNAIL_TYPES)[number];
export const isThumbnailType = (value: string | null): value is ThumbnailType => THUMBNAIL_TYPES.includes(value as ThumbnailType);
const MAX_THUMBNAIL = 1024 * 1024;
/** Creative images of the ad previews (feature 008) are larger than the 400 px thumbnails. */
export const MAX_MEDIA_IMAGE = 4 * 1024 * 1024;

/** Whether a creative image address may be fetched (SR-005): https on Meta's CDN hosts; with the test hook, that host. */
export function isThumbnailUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:" && THUMBNAIL_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && url.hostname === env.ADS_TEST_HOST && (url.protocol === "http:" || url.protocol === "https:");
}

export type Picture = { bytes: Buffer; type: ThumbnailType };

/**
 * A creative image from Meta's CDN as bytes (no credentials, no redirects, ≤ `max` (1 MB), image types only). `gone`: that
 * address brings none; `later`: it may still, only the network or Meta failed just now.
 */
export async function fetchPicture(value: string, max = MAX_THUMBNAIL, timeoutMs = WORKER_TIMEOUT_MS): Promise<Picture | "gone" | "later"> {
  if (!isThumbnailUrl(value)) return "gone";
  try {
    const response = await fetch(value, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: THUMBNAIL_TYPES.join(", ") } });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? null;
    if (response.status !== 200 || !isThumbnailType(type) || Number(response.headers.get("content-length") ?? 0) > max || !response.body) {
      await response.body?.cancel();
      return response.status >= 500 || response.status === 429 ? "later" : "gone";
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength;
      if (size > max) {
        await reader.cancel();
        return "gone";
      }
      chunks.push(chunk.value);
    }
    return size ? { bytes: Buffer.concat(chunks), type } : "gone";
  } catch {
    return "later";
  }
}

/** `fetchPicture` for whoever asks again anyway: the image, or null. */
export async function fetchThumbnail(...args: Parameters<typeof fetchPicture>): Promise<Picture | null> {
  const picture = await fetchPicture(...args);
  return typeof picture === "string" ? null : picture;
}

const VIDEO_HOSTS = /(^|\.)(fbcdn\.net|facebook\.com|cdninstagram\.com)$/;
const MAX_VIDEO = 500 * 1024 * 1024;
const VIDEO_IDLE_MS = 60_000;
const REDIRECTS = 3;

/** Whether a video source address may be fetched: https on Meta's video hosts; with the test hook, that host. */
export function isVideoUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:" && VIDEO_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && url.hostname === env.ADS_TEST_HOST && (url.protocol === "http:" || url.protocol === "https:");
}

/** A byte range as the browser sends it (`bytes=a-b`, `bytes=a-`, `bytes=-n`); anything else is dropped. */
const RANGE = /^bytes=(\d{0,15})-(\d{0,15})$/;

/**
 * Opens a video from Meta's CDN for streaming to the member (feature 008): no credentials or cookies, a forwarded byte
 * range, redirects followed only to the same host list, video types only, at most 500 MB, aborted after 60 s without
 * data. Answers the upstream status (200 or 206), its headers that matter and the body as a stream; null when refused.
 */
export async function openVideo(value: string, range: string | null): Promise<{ status: number; headers: Headers; body: ReadableStream<Uint8Array> } | null> {
  const headers: Record<string, string> = { Accept: "video/*" };
  const wanted = range?.trim() ?? "";
  if (RANGE.test(wanted) && wanted !== "bytes=-") headers.Range = wanted;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), VIDEO_IDLE_MS);
  let url = value;
  let response: Response | null = null;
  try {
    for (let hop = 0; hop <= REDIRECTS; hop++) {
      if (!isVideoUrl(url)) {
        clearTimeout(timer);
        return null;
      }
      response = await fetch(url, { headers, redirect: "manual", signal: idle.signal, credentials: "omit" });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) break;
      await response.body?.cancel();
      url = new URL(location, url).toString();
      response = null;
    }
  } catch {
    clearTimeout(timer);
    return null;
  }
  const type = response?.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ?? "";
  const length = Number(response?.headers.get("content-length") ?? 0);
  if (!response?.body || (response.status !== 200 && response.status !== 206) || !/^video\/[\w.+-]{1,50}$/.test(type) || length > MAX_VIDEO) {
    clearTimeout(timer);
    await response?.body?.cancel();
    return null;
  }
  const out = new Headers({ "Content-Type": type });
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
    const v = response.headers.get(name);
    if (v && v.length < 200) out.set(name, v);
  }
  const reader = response.body.getReader();
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value: chunk } = await reader.read();
        clearTimeout(timer);
        if (done) return controller.close();
        sent += chunk.byteLength;
        if (sent > MAX_VIDEO) {
          await reader.cancel();
          return controller.error(new Error("video too large"));
        }
        timer = setTimeout(() => idle.abort(), VIDEO_IDLE_MS);
        controller.enqueue(chunk);
      } catch (error) {
        clearTimeout(timer);
        controller.error(error);
      }
    },
    async cancel() {
      clearTimeout(timer);
      await reader.cancel().catch(() => undefined);
    },
  });
  return { status: response.status, headers: out, body };
}

const HOSTED_LOGIN_HOSTS = /(^|\.)(zernio\.com|facebook\.com)$/;

/**
 * A login page a member may be sent to (Zernio's authUrl): https on Zernio's or Facebook's domains; with the test hook,
 * the test host or localhost (the browser in e2e reaches the fake server through a published port).
 */
export function isHostedLoginUrl(value: string, env: Record<string, string | undefined> = process.env): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol === "https:" && HOSTED_LOGIN_HOSTS.test(url.hostname)) return true;
  return Boolean(env.ADS_TEST_HOST) && (url.hostname === env.ADS_TEST_HOST || url.hostname === "localhost") && (url.protocol === "http:" || url.protocol === "https:");
}
