import { createHash, randomUUID } from "node:crypto";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { adAccount, changePreview, metaConnection } from "@/db/schema";
import {
  type Applied,
  byKey,
  type ChangeOutcome,
  type Connection,
  connectionColumns,
  currencyProblem,
  type Found,
  reachable,
  readError,
  recordChange,
  recordPreview,
  type Refused,
  refusalDetail,
  send,
  shownPreview,
  type Source,
  sourceOf,
  writeAuth,
  writeError,
} from "@/lib/ad-changes";
import {
  type Bid,
  BID_STRATEGIES,
  canonical,
  changesBetween,
  type EditChange,
  type EditValues,
  GEO_KEYS,
  type Place,
  PLACEMENTS,
  radiusKm,
  type Recorded,
  recordedChanges,
  shownAudience,
  shownPlacements,
  type Targeting,
} from "@/lib/ad-edit-text";
import type { EditableObject } from "@/lib/ad-object";
import { type ChangeRow, ForbiddenCall, type HttpResult, type SEARCH_LOCALES, validateEdit } from "@/lib/ads-http";
import type { Outcome } from "@/lib/ads-types";
import { db } from "@/lib/db";
import * as graph from "@/lib/meta-graph";
import { majorToMetaAmount, metaAmountToMajor } from "@/lib/meta-currency";
import { allow } from "@/lib/rate-limit";
import { actorIsActive, type Allowed } from "@/lib/team";
import * as zernio from "@/lib/zernio";

// Feature 022: a member edits a campaign's or an ad set's name, dates, bid, audience and placements. The form shows
// Meta's values of now; the preview works out what changed, asks Meta whether it would take exactly that, and keeps
// both sides; the confirmation writes what was kept, and only while Meta still has the values the member saw.

export type EditTarget = { type: "campaign" | "adset"; id: string };
export type EditForm = {
  type: "campaign" | "adset";
  id: string;
  name: string;
  status: "active" | "paused";
  account: { id: string; name: string; currency: string; timeZone: string };
  campaign: { id: string; name: string };
  /** Read live. */
  values: EditValues;
  /**
   * `bid`: full = strategy and amount; amount = the campaign holds the strategy, the ad set its limit; release = only
   * back to LOWEST_COST_WITHOUT_CAP (Meta has no amount on a campaign); none = shown, not editable.
   */
  can: { start: boolean; end: boolean; endRemovable: boolean; bid: "full" | "amount" | "release" | "none"; audience: boolean; placements: boolean };
  /** What the form does not show and never changes. */
  kept: { interests: number; audiences: number; excluded: number; otherPlaces: number; otherPlacements: number };
};

const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
export const editValues = z.strictObject({
  name: z.string().max(1000),
  start: localTime.nullable(),
  end: localTime.nullable(),
  bid: z.strictObject({ strategy: z.enum(BID_STRATEGIES), amount: z.string().max(20).nullable(), roas: z.string().max(20).nullable() }).nullable(),
  audience: z
    .strictObject({
      places: z
        .array(
          z
            .strictObject({ kind: z.enum(["country", "region", "city", "zip"]), key: z.string().regex(/^[\w: -]{1,64}$/), name: z.string().min(1).max(200), country: z.string().max(10).nullable(), radius: z.number().int().min(1).max(100).nullable() })
            .refine((p) => p.kind !== "country" || /^[A-Z]{2}$/.test(p.key)),
        )
        .max(2500),
      ageMin: z.number().int(),
      ageMax: z.number().int(),
      gender: z.enum(["all", "men", "women"]),
      advantage: z.boolean(),
    })
    .nullable(),
  placements: z.array(z.string().max(80)).max(40).nullable(),
});
export const editRequest = z.strictObject({ key: z.uuid(), type: z.enum(["campaign", "adset"]), id: z.string().regex(/^\d{1,32}$/) });

// ---- Times on the ad account's clock

/** The zone's offset at a moment ("+01:00"). */
function offsetAt(at: number, timeZone: string): string {
  const zone = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value;
  return zone?.slice("GMT".length) || "+00:00";
}
/** A moment as the ad account's clock shows it ("2026-11-01T00:00:00+01:00"). */
function onClock(at: number, timeZone: string): string {
  const offset = offsetAt(at, timeZone);
  const minutes = (offset.startsWith("-") ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  return new Date(at + minutes * 60_000).toISOString().slice(0, 19) + offset;
}
/** The moment a member typed on that clock; null when the clock never shows it (the hour summer time skips). */
export function momentOf(local: string, timeZone: string): number | null {
  const guess = Date.parse(`${local}:00Z`);
  if (Number.isNaN(guess)) return null;
  // The offset at the guess, then at the result: right across a change of summer time too.
  const near = Date.parse(`${local}:00${offsetAt(guess, timeZone)}`);
  const at = Date.parse(`${local}:00${offsetAt(near, timeZone)}`);
  return onClock(at, timeZone).startsWith(local) ? at : null;
}

// ---- What the form shows

const LIMIT: Record<Bid["strategy"], "amount" | "roas" | null> = { LOWEST_COST_WITHOUT_CAP: null, LOWEST_COST_WITH_BID_CAP: "amount", COST_CAP: "amount", LOWEST_COST_WITH_MIN_ROAS: "roas" };

type Context = Pick<Found, "currency" | "timeZone">;
type Shown = Pick<EditForm, "values" | "can" | "kept">;

/** Everything in a targeting group's lists (`flexible_spec`, `exclusions`, a set of locations). */
const entries = (group: unknown) => Object.values(group ?? {}).reduce((n: number, list) => n + (Array.isArray(list) ? list.length : 0), 0);
const count = (list: unknown) => (Array.isArray(list) ? list.length : 0);

/** Placements of the spec the form has no box for. */
function otherPositions(targeting: Targeting): string[] {
  return Object.entries(targeting).flatMap(([key, chosen]) => {
    const platform = /^([a-z_]+)_positions$/.exec(key)?.[1];
    if (!platform || platform.startsWith("effective_") || !Array.isArray(chosen)) return [];
    const known = Object.hasOwn(PLACEMENTS, platform) ? PLACEMENTS[platform as keyof typeof PLACEMENTS] : [];
    return chosen.filter((p) => !known.includes(p));
  });
}

/** The live object as the form shows it: the values, what may be changed now, and what stays out of sight. */
export function shownForm(live: EditableObject, type: EditTarget["type"], { currency, timeZone }: Context, now = Date.now()): Shown {
  const local = (time: string | null) => time && onClock(Date.parse(time), timeZone).slice(0, 16);
  const adset = type === "adset";
  const own = live.dailyBudget !== null || live.lifetimeBudget !== null;
  // Whoever holds the budget holds the strategy; Meta leaves the strategy out where nothing was chosen.
  const holder = own ? live : live.parent;
  const strategy = BID_STRATEGIES.find((s) => s === (holder?.bidStrategy ?? (live.bidAmount === null ? "LOWEST_COST_WITHOUT_CAP" : null)));
  const bid: Bid | null = holder && strategy
    ? {
        strategy,
        amount: LIMIT[strategy] === "amount" && live.bidAmount !== null ? metaAmountToMajor(live.bidAmount, currency) : null,
        roas: LIMIT[strategy] === "roas" && live.roasFloor !== null ? String(live.roasFloor / 10_000) : null,
      }
    : null;
  const targeting = live.targeting;
  const geo = Object.entries((targeting?.geo_locations as object | undefined) ?? {}).filter(([key]) => key !== "location_types" && !(Object.values(GEO_KEYS) as string[]).includes(key));
  return {
    values: {
      name: live.name ?? "",
      start: adset ? local(live.start) : null,
      end: adset ? local(live.end) : null,
      bid,
      audience: targeting && shownAudience(targeting),
      placements: targeting && shownPlacements(targeting),
    },
    can: {
      start: adset && live.start !== null && Date.parse(live.start) > now,
      end: adset,
      endRemovable: adset && live.lifetimeBudget === null && !live.parent?.lifetimeBudget,
      bid: !bid ? "none" : adset ? (own ? "full" : LIMIT[bid.strategy] ? "amount" : "none") : LIMIT[bid.strategy] ? "release" : "none",
      audience: targeting !== null,
      placements: targeting !== null,
    },
    kept: {
      interests: count(targeting?.interests) + count(targeting?.behaviors) + (Array.isArray(targeting?.flexible_spec) ? targeting.flexible_spec.reduce((n: number, group) => n + entries(group), 0) : 0),
      audiences: count(targeting?.custom_audiences),
      excluded: count(targeting?.excluded_custom_audiences) + entries(targeting?.exclusions) + entries(targeting?.excluded_geo_locations),
      otherPlaces: entries(Object.fromEntries(geo)),
      otherPlacements: targeting ? otherPositions(targeting).length : 0,
    },
  };
}

// ---- What an edit changes

/** A typed bid in the form it is kept and compared in; null when its limit is missing or not a valid one. */
function tidyBid({ strategy, amount, roas }: Bid, currency: string): Bid | null {
  if (LIMIT[strategy] === "amount") {
    const units = majorToMetaAmount(amount ?? "", currency);
    return units === null ? null : { strategy, amount: metaAmountToMajor(units, currency), roas: null };
  }
  if (LIMIT[strategy] === "roas") {
    const typed = (roas ?? "").trim().replace(",", ".");
    // Meta's range for roas_average_floor: 0.01 to 1000.
    return /^\d{1,4}(\.\d{1,4})?$/.test(typed) && Number(typed) >= 0.01 && Number(typed) <= 1000 ? { strategy, amount: null, roas: String(Number(typed)) } : null;
  }
  return { strategy, amount: null, roas: null };
}

/**
 * Meta's targeting spec with the form's audience and placements in it: only the parts that differ from what the spec
 * says now are written, entries that stay are the ones Meta sent (a radius in miles too), and everything the form does
 * not show is carried along.
 */
export function mergeTargeting(live: Targeting, audience: NonNullable<EditValues["audience"]>, placements: string[] | null): Targeting {
  const now = shownAudience(live);
  const next: Targeting = { ...live };
  const geo: Record<string, unknown> = { ...(live.geo_locations as object | undefined) };
  for (const [kind, key] of Object.entries(GEO_KEYS)) {
    const wanted = new Map(audience.places.filter((p) => p.kind === kind).map((p) => [p.key, p]));
    const had = Array.isArray(geo[key]) ? (geo[key] as (string | Record<string, unknown>)[]) : [];
    const list = had.flatMap((entry) => {
      const id = typeof entry === "string" ? entry : String(entry.key);
      const place = wanted.get(id);
      if (!place) return [];
      wanted.delete(id);
      if (typeof entry === "string" || kind !== "city" || radiusKm(entry) === place.radius) return [entry];
      const rest = Object.fromEntries(Object.entries(entry).filter(([k]) => k !== "radius" && k !== "distance_unit"));
      return [place.radius === null ? rest : { ...rest, radius: place.radius, distance_unit: "kilometer" }];
    });
    for (const p of wanted.values()) list.push(kind === "country" ? p.key : { key: p.key, name: p.name, ...(p.radius !== null && { radius: p.radius, distance_unit: "kilometer" }) });
    if (list.length) geo[key] = list;
    else delete geo[key];
  }
  if (canonical(geo) !== canonical(live.geo_locations ?? {})) next.geo_locations = geo;
  if (audience.ageMin !== now.ageMin || audience.ageMax !== now.ageMax) Object.assign(next, { age_min: audience.ageMin, age_max: audience.ageMax });
  if (audience.gender !== now.gender) {
    if (audience.gender === "all") delete next.genders;
    else next.genders = [audience.gender === "men" ? 1 : 2];
  }
  if (audience.advantage !== now.advantage) {
    next.targeting_automation = { ...(live.targeting_automation as object | undefined), advantage_audience: audience.advantage ? 1 : 0 };
    // The suggested ages belong to Advantage+ audience.
    if (!audience.advantage) delete next.age_range;
  }
  const chosen = placements && Object.entries(PLACEMENTS).flatMap(([platform, codes]) => codes.map((p) => `${platform}:${p}`).filter((code) => placements.includes(code)));
  if (canonical(chosen) === canonical(shownPlacements(live))) return next;
  const named: string[] = Array.isArray(live.publisher_platforms) ? live.publisher_platforms : [];
  const platforms = named.filter((p) => !Object.hasOwn(PLACEMENTS, p));
  for (const [platform, codes] of Object.entries(PLACEMENTS)) {
    const key = `${platform}_positions`;
    // A platform named without positions has all of them, also ones this form does not know: it stays that way.
    if (!Array.isArray(live[key]) && named.includes(platform) && codes.every((p) => chosen?.includes(`${platform}:${p}`))) {
      platforms.push(platform);
      continue;
    }
    const others = (Array.isArray(live[key]) ? (live[key] as string[]) : []).filter((p) => !codes.includes(p));
    const list = [...codes.filter((p) => chosen?.includes(`${platform}:${p}`)), ...others];
    delete next[key];
    if (chosen && list.length) {
      next[key] = list;
      platforms.push(platform);
    }
  }
  if (chosen && platforms.length) next.publisher_platforms = platforms;
  else {
    // Automatic: Meta places the ads wherever no platform is named.
    delete next.publisher_platforms;
    for (const key of Object.keys(next)) if (key.endsWith("_positions")) delete next[key];
  }
  return next;
}

/** Whether another end makes an ad set spend again: its end stopped it, but its own switch is still on. Nobody was asked about that, so it is paused first. */
const startsAgain = (live: EditableObject, after: Recorded, now: number) => after.end !== undefined && live.status === "active" && live.end !== null && Date.parse(live.end) <= now;

/**
 * Both sides of the edit a member asked for, holding only what differs from the live object, or the code of the first
 * value that cannot be written. The rules are Meta's: an ad set's start moves only before it started, an end lies after
 * the start and in the future and may go only on a daily budget, Advantage+ audience takes a youngest age of 18 to 25
 * and always 65 as the oldest, a city's radius is 17 to 80 km.
 */
export function planEdit(live: EditableObject, type: EditTarget["type"], context: Context, values: EditValues, now = Date.now()): { before: Recorded; after: Recorded } | { error: string } {
  const { currency, timeZone } = context;
  const { values: shown, can, kept } = shownForm(live, type, context, now);
  const before: Recorded = {};
  const after: Recorded = {};
  const name = values.name.trim();
  if (name !== shown.name.trim()) {
    if (!name || name.length > 255 || /\p{Cc}/u.test(name)) return { error: "name_invalid" };
    before.name = shown.name;
    after.name = name;
  }

  const at = (time: string | null) => (time === null ? null : Date.parse(time));
  let [start, end] = [at(live.start), at(live.end)];
  if (type === "adset" && values.start !== shown.start) {
    if (!can.start) return { error: "start_passed" };
    start = values.start === null ? null : momentOf(values.start, timeZone);
    if (start === null) return { error: "date_invalid" };
    if (start <= now) return { error: "start_in_past" };
    before.start = live.start && onClock(Date.parse(live.start), timeZone);
    after.start = onClock(start, timeZone);
  }
  if (type === "adset" && values.end !== shown.end) {
    end = values.end === null ? null : momentOf(values.end, timeZone);
    if (values.end !== null && end === null) return { error: "date_invalid" };
    if (end === null && !can.endRemovable) return { error: "end_required" };
    if (end !== null && end <= now) return { error: "end_too_early" };
    before.end = live.end && onClock(Date.parse(live.end), timeZone);
    after.end = end === null ? null : onClock(end, timeZone);
    if (startsAgain(live, after, now)) return { error: "ended_active" };
  }
  if ((after.start || after.end) && start !== null && end !== null && end <= start) return { error: "end_too_early" };

  if (values.bid && canonical(values.bid) !== canonical(shown.bid)) {
    const bid = tidyBid(values.bid, currency);
    if (!bid) return { error: "bid_invalid" };
    if (canonical(bid) !== canonical(shown.bid)) {
      const allowed = can.bid === "full" || (can.bid === "release" && bid.strategy === "LOWEST_COST_WITHOUT_CAP") || (can.bid === "amount" && bid.strategy === shown.bid?.strategy);
      if (!allowed) return { error: "bid_not_here" };
      before.bid = shown.bid;
      after.bid = bid;
      if (can.bid === "amount") after.limitOnly = true;
    }
  }

  if (values.audience && type === "adset") {
    if (!live.targeting || !shown.audience) return { error: "edit_unreadable" };
    const { audience, placements } = values;
    if (placements?.some((code) => !Object.entries(PLACEMENTS).some(([platform, codes]) => codes.some((p) => code === `${platform}:${p}`)))) return { error: "invalid" };
    const targeting = mergeTargeting(live.targeting, audience, placements);
    const changed = changesBetween({ targeting: live.targeting }, { targeting });
    const has = (field: EditChange["field"]) => changed.some((c) => c.field === field);
    if (has("places")) {
      if (!audience.places.length && !kept.otherPlaces) return { error: "place_required" };
      const radii = new Set(shown.audience.places.map((p) => `${p.key}:${p.radius}`));
      if (audience.places.some((p) => p.radius !== null && !radii.has(`${p.key}:${p.radius}`) && (p.kind !== "city" || p.radius < 17 || p.radius > 80))) return { error: "radius_invalid" };
    }
    if (has("age") && (audience.ageMin < 13 || audience.ageMax > 65 || audience.ageMin > audience.ageMax)) return { error: "age_invalid" };
    if (audience.advantage && (has("age") || has("advantage")) && (audience.ageMin < 18 || audience.ageMin > 25 || audience.ageMax !== 65)) return { error: "age_advantage" };
    if (placements && has("placements") && !placements.length && !kept.otherPlacements) return { error: "placement_required" };
    if (changed.length) {
      before.targeting = live.targeting;
      after.targeting = targeting;
    }
  }
  return changesBetween(before, after).length ? { before, after } : { error: "nothing_changed" };
}

// ---- The form, its preview and the confirmation

const readLive = (source: Source, { type, id }: EditTarget): Promise<Outcome<EditableObject>> =>
  source.kind === "native" ? graph.readEditable(source.credentials, type, id) : zernio.readEditable(source.key, source.accountId, type, id);

/** The object read now, on the account it should be on and with a switch (an archived one keeps its settings). */
async function open(target: EditTarget) {
  const reached = await reachable(target);
  if ("error" in reached) return reached;
  const live = await readLive(reached.source, target);
  if (!live.ok) return { error: readError(live.error, reached.source.kind) };
  if (live.value.accountId !== reached.found.adAccountId) return { error: "not_found" };
  if (live.value.status === "other") return { error: "not_changeable" };
  return { ...reached, live: live.value, status: live.value.status };
}

/** Everything the edit form shows, read from Meta now; it counts against the member's 30 live previews a minute. */
export async function loadEdit(memberId: string, target: EditTarget): Promise<{ ok: true; form: EditForm } | Refused> {
  if (!allow(`ad-change-preview:${memberId}`, 30, 60_000)) return { ok: false, error: "rate_limited" };
  const opened = await open(target);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { found, live, status } = opened;
  const name = live.name ?? found.name;
  return {
    ok: true,
    form: {
      ...target,
      name,
      status,
      account: { id: found.adAccountId, name: found.accountName, currency: found.currency, timeZone: found.timeZone },
      campaign: target.type === "campaign" ? { id: target.id, name } : { id: live.parent?.id ?? found.campaignId, name: live.parent?.name ?? found.campaignId },
      ...shownForm(live, target.type, found),
    },
  };
}

/** What an edit would change, after Meta said it would take it; kept under a key for 10 minutes, exactly as it will be written. */
export async function previewEdit(memberId: string, target: EditTarget, values: EditValues): Promise<{ ok: true; key: string; name: string; changes: EditChange[]; learning: boolean } | Refused> {
  const opened = await open(target);
  if ("error" in opened) return { ok: false, error: opened.error };
  const { found, source, live } = opened;
  const audience = values.audience && (await withFoundNames(memberId, found.adAccountId, live, values.audience));
  if (values.audience && !audience) return { ok: false, error: "place_unknown" };
  const planned = planEdit(live, target.type, found, { ...values, audience });
  if ("error" in planned) return { ok: false, error: planned.error };
  const { before, after } = planned;
  const wrong = after.bid?.amount && (await currencyProblem(source, found));
  if (wrong) return { ok: false, error: wrong };

  const key = randomUUID();
  const draft: ChangeRow = { source: source.kind, adAccountId: found.adAccountId, objectType: target.type, objectId: target.id, field: "edit", before: canonical(before), after: JSON.stringify(after), currency: found.currency, idempotencyKey: key };
  let checked: HttpResult | null;
  try {
    checked = await validateEdit(draft, writeAuth(source));
  } catch (error) {
    // A spec Meta had but our own list of writes does not take: said now, not at the confirmation.
    if (error instanceof ForbiddenCall) return { ok: false, error: "edit_unreadable" };
    throw error;
  }
  const refused = checked && writeError(source.kind, checked, "edit");
  if (refused) {
    const detail = refused === "edit_refused" && checked?.ok ? refusalDetail(checked.body) : undefined;
    return { ok: false, error: refused, ...(detail && { detail }) };
  }

  const name = live.name ?? found.name;
  await recordPreview([{ key, field: "edit", memberId, objectType: target.type, objectId: target.id, value: JSON.stringify([draft.before, draft.after, source.kind]), name }]);
  const changes = changesBetween(before, after);
  // Meta counts a new audience, placement or bid as a significant edit; a name or a date is not one.
  return { ok: true, key, name, changes, learning: changes.some((c) => c.field !== "name" && c.field !== "start" && c.field !== "end") };
}

/** Confirms a previewed edit: written once, whole, and only while Meta still has the values the member saw. */
export async function applyEdit(memberId: string, { key, type, id }: z.infer<typeof editRequest>, allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<ChangeOutcome> {
  const known = await byKey(key, { id, field: "edit" }, memberId);
  if (known) return known;
  const shown = await shownPreview(key, "edit", memberId, type, id);
  if (!shown?.value) return { ok: false, error: "preview_expired" };
  const [before, after, way] = JSON.parse(shown.value) as [string, string, Source["kind"]];
  const reached = await reachable({ type, id });
  if ("error" in reached) return { ok: false, error: reached.error };
  const { found, source } = reached;
  // It was planned and checked for one of the two services: another way in needs another look.
  if (source.kind !== way) return { ok: false, error: "preview_expired" };
  const request = { type, id, field: "edit" as const, after };
  const name = shown.name ?? id;
  const recorded = await recordChange(memberId, { found, source, key, request, before, name, currency: found.currency }, allowed);
  if ("ok" in recorded) return recorded;
  const settings = Object.keys(JSON.parse(before) as Recorded);
  let seen: EditableObject | null = null;
  const applied: Applied = {
    found,
    request,
    before,
    name,
    memberId,
    look: async () => {
      const live = await readLive(source, { type, id });
      if (!live.ok) return live;
      seen = live.value;
      const { bid } = shownForm(live.value, type, found).values;
      const time = (value: string | null) => value && onClock(Date.parse(value), found.timeZone);
      const now: Record<string, unknown> = { name: live.value.name ?? "", start: time(live.value.start), end: time(live.value.end), bid, targeting: live.value.targeting };
      return { ok: true, value: { object: live.value, value: canonical(Object.fromEntries(settings.map((s) => [s, now[s]]))) } };
    },
    reached: (value) => recordedChanges(value, after).length === 0,
    stands: recorded.stands,
  };
  // It may have ended, or been switched on, since the review.
  return send(recorded.id, source, applied, async () => (seen && startsAgain(seen, JSON.parse(after) as Recorded, Date.now()) ? "ended_active" : null));
}

// ---- Locations

/** How long a found location may be added: a form can stay open for a day. */
const PLACES_FOR = "1 day";
/** One key per member and ad account: a location found twice is kept once. */
const placesKey = (memberId: string, adAccountId: string) => createHash("sha256").update(`places:${memberId}:${adAccountId}`).digest("hex").slice(0, 32);
const placeField = ({ kind, key }: Pick<Place, "kind" | "key">) => `place:${kind}:${key}`;

/**
 * The audience with the name of every added location as our own search found it for this member, so that the review, the
 * history and the team's mail never show a name the browser made up; null when one was never found. A country is its code.
 */
async function withFoundNames(memberId: string, adAccountId: string, live: EditableObject, audience: NonNullable<EditValues["audience"]>) {
  const had = new Set(live.targeting ? shownAudience(live.targeting).places.map(placeField) : []);
  const added = audience.places.filter((p) => p.kind !== "country" && !had.has(placeField(p)));
  if (!added.length) return audience;
  const rows = await db
    .select({ field: changePreview.field, name: changePreview.name })
    .from(changePreview)
    .where(and(eq(changePreview.key, placesKey(memberId, adAccountId)), eq(changePreview.memberId, memberId), inArray(changePreview.field, added.map(placeField)), gt(changePreview.expiresAt, sql`now()`)));
  const names = new Map(rows.map((r) => [r.field, r.name]));
  if (added.some((p) => !names.get(placeField(p)))) return null;
  return { ...audience, places: audience.places.map((p) => ({ ...p, name: names.get(placeField(p)) ?? p.name })) };
}

/** Locations by name for the audience, as the ad account's own connection finds them; what was found is kept for the preview. */
export async function searchPlaces(memberId: string, adAccountId: string, q: string, locale: (typeof SEARCH_LOCALES)[number] = "en_US"): Promise<{ ok: true; places: Place[] } | Refused> {
  const [account] = await db
    .select({ tracked: adAccount.tracked, connection: connectionColumns })
    .from(adAccount)
    .leftJoin(metaConnection, eq(metaConnection.id, adAccount.connectionId))
    .where(eq(adAccount.id, adAccountId));
  if (!account) return { ok: false, error: "not_found" };
  if (!account.tracked) return { ok: false, error: "not_tracked" };
  const source = await sourceOf(account.connection as Connection | null);
  if (!source) return { ok: false, error: "reconnect_required" };
  const found = source.kind === "native" ? await graph.searchLocations(source.credentials, q, locale) : await zernio.searchLocations(source.key, source.accountId, adAccountId, q, locale);
  if (!found.ok) return { ok: false, error: readError(found.error, source.kind) };
  const kept = new Map(found.value.filter((p) => p.kind !== "country").map((p) => [placeField(p), p.name]));
  if (kept.size) {
    const expiresAt = sql`now() + ${PLACES_FOR}::interval`;
    await db
      .insert(changePreview)
      .values([...kept].map(([field, name]) => ({ key: placesKey(memberId, adAccountId), field, memberId, objectType: "place", objectId: adAccountId, name, expiresAt })))
      .onConflictDoUpdate({ target: [changePreview.key, changePreview.field], set: { name: sql`excluded.name`, expiresAt: sql`excluded.expires_at` } });
  }
  return { ok: true, places: found.value };
}
