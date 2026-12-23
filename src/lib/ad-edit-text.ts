// Feature 022, pure and browser-safe: the settings of a campaign, an ad set or an ad a member may edit, and what one edit
// changed. An `edit` row of `ad_change` holds only the changed settings, before and after (`Recorded`), Meta's whole
// targeting spec when any part of the audience or the placements changed, and the ad's whole creative when any part of
// what the ad shows changed.

export const BID_STRATEGIES = ["LOWEST_COST_WITHOUT_CAP", "LOWEST_COST_WITH_BID_CAP", "COST_CAP", "LOWEST_COST_WITH_MIN_ROAS"] as const;
/** `amount` in major units ("12.50"), `roas` as a multiplier ("2.5"). */
export type Bid = { strategy: (typeof BID_STRATEGIES)[number]; amount: string | null; roas: string | null };
/** `radius` in km, cities only; null = the city itself. */
export type Place = { kind: "country" | "region" | "city" | "zip"; key: string; name: string; country: string | null; radius: number | null };

/** Meta's position codes (placement targeting, v27). Not here: positions that go with nothing else or need their own setup (sponsored messages, WhatsApp). */
export const PLACEMENTS: Record<"facebook" | "instagram" | "messenger" | "audience_network" | "threads", readonly string[]> = {
  facebook: ["feed", "story", "facebook_reels", "marketplace", "video_feeds", "instream_video", "facebook_reels_overlay", "search", "profile_feed", "notification", "right_hand_column"],
  instagram: ["stream", "story", "reels", "explore", "explore_home", "profile_feed", "profile_reels", "ig_search"],
  messenger: ["story"],
  audience_network: ["classic", "rewarded_video"],
  threads: ["threads_stream"],
};

export type EditValues = {
  name: string;
  /** "YYYY-MM-DDTHH:mm" in the ad account's time zone; ad sets only. */
  start: string | null;
  end: string | null;
  bid: Bid | null;
  /** Ad sets only; `advantage`: Advantage+ audience. */
  audience: { places: Place[]; ageMin: number; ageMax: number; gender: "all" | "men" | "women"; advantage: boolean } | null;
  /** null = automatic (Advantage+), else "platform:position" codes; ad sets only. */
  placements: string[] | null;
};

export type EditChange =
  | { field: "name" | "start" | "end"; before: string | null; after: string | null }
  | { field: "bid"; before: Bid | null; after: Bid | null }
  | { field: "places"; before: Place[]; after: Place[] }
  | { field: "age"; before: [number, number]; after: [number, number] }
  | { field: "gender"; before: "all" | "men" | "women"; after: "all" | "men" | "women" }
  | { field: "advantage"; before: boolean; after: boolean }
  | { field: "placements"; before: string[] | null; after: string[] | null }
  | { field: "text" | "headline" | "description" | "button" | "link"; before: string | null; after: string | null }
  | { field: "form"; before: LeadForm | null; after: LeadForm | null }
  /** `after`: the id of the chosen `ad_image` (`cover`: of a video). */
  | { field: "picture" | "cover"; before: null; after: string }
  /** `before`: Meta's id of the video the ad had, null when it had a picture; `after`: the id of the chosen `ad_video`. */
  | { field: "video"; before: string | null; after: string };

/** Meta's targeting spec as it was read: only the keys named in this file are understood, the rest is carried along. */
export type Targeting = Record<string, unknown>;
export type LeadForm = { id: string; name: string };
/** What an ad shows, as far as the form changes it; `button` is Meta's code, `video` the chosen `ad_video`, `picture` the chosen `ad_image`, which is the cover of an ad with a video. */
export type AdContent = { text?: string | null; headline?: string | null; description?: string | null; button?: string | null; link?: string | null; form?: LeadForm; picture?: string; video?: string };
/** Meta's creative as it was read: only what `ad-content.ts` names is understood, the rest is carried along. */
export type RawCreative = Record<string, unknown> & { id: string };
/** One side of an `edit` row. Times are ISO texts in the ad account's offset; `limitOnly`: the campaign holds the strategy; `creative` only before. */
export type Recorded = { name?: string; start?: string | null; end?: string | null; bid?: Bid | null; limitOnly?: true; targeting?: Targeting; creative?: RawCreative } & AdContent;

export const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const texts = (value: unknown) => list(value).filter((v): v is string => typeof v === "string");
const text = (value: unknown) => (typeof value === "string" || typeof value === "number" ? String(value) : null);

/** JSON with every object's keys in order, so two specs compare by what they say. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => (typeof v === "object" && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
}

/** Meta's lists of `geo_locations` the form shows, by kind of place. */
export const GEO_KEYS = { country: "countries", region: "regions", city: "cities", zip: "zips" } as const;
const KM_PER_MILE = 1.609344;

/** A city's radius in whole km as the form shows it; Meta's default unit is the mile. */
export function radiusKm(city: Record<string, unknown>): number | null {
  const radius = Number(city.radius ?? 0);
  return radius > 0 ? Math.round(city.distance_unit === "kilometer" ? radius : radius * KM_PER_MILE) : null;
}

/** The part of the audience the form shows. */
export function shownAudience(targeting: Targeting): NonNullable<EditValues["audience"]> {
  const geo = record(targeting.geo_locations);
  const places = (["region", "city", "zip"] as const).flatMap((kind) =>
    list(geo[GEO_KEYS[kind]]).flatMap((entry): Place[] => {
      const place = record(entry);
      const key = text(place.key);
      return key ? [{ kind, key, name: text(place.name) ?? key, country: text(place.country), radius: kind === "city" ? radiusKm(place) : null }] : [];
    }),
  );
  const genders = list(targeting.genders);
  return {
    places: [...texts(geo.countries).map((code): Place => ({ kind: "country", key: code, name: code, country: code, radius: null })), ...places],
    ageMin: Number(targeting.age_min ?? 18),
    ageMax: Number(targeting.age_max ?? 65),
    // Meta: 1 men, 2 women; none or both = everyone.
    gender: genders.length === 1 ? (genders[0] === 1 ? "men" : genders[0] === 2 ? "women" : "all") : "all",
    advantage: record(targeting.targeting_automation).advantage_audience === 1,
  };
}

const PLATFORMS = Object.entries(PLACEMENTS);
/** The placements the form shows; null when Meta places the ads itself. A platform without positions means all of them. */
export function shownPlacements(targeting: Targeting): string[] | null {
  const platforms = texts(targeting.publisher_platforms);
  if (!platforms.length) return null;
  return PLATFORMS.filter(([platform]) => platforms.includes(platform)).flatMap(([platform, positions]) => {
    const chosen = texts(targeting[`${platform}_positions`]);
    return (chosen.length ? positions.filter((p) => chosen.includes(p)) : positions).map((p) => `${platform}:${p}`);
  });
}

const placeKeys = (places: Place[]) => canonical(places.map((p) => `${p.kind}:${p.key}:${p.radius}`).sort());
const minutes = (time: string | null) => time?.slice(0, 16) ?? null;

/** What differs between the two sides of an edit, as a member reads it. */
export function changesBetween(before: Recorded, after: Recorded): EditChange[] {
  const changes: EditChange[] = [];
  if (after.name !== undefined && before.name !== after.name) changes.push({ field: "name", before: before.name ?? null, after: after.name });
  for (const field of ["start", "end"] as const) {
    const [was, is] = [minutes(before[field] ?? null), minutes(after[field] ?? null)];
    if (after[field] !== undefined && was !== is) changes.push({ field, before: was, after: is });
  }
  if (after.bid !== undefined && canonical(before.bid) !== canonical(after.bid)) changes.push({ field: "bid", before: before.bid ?? null, after: after.bid });
  if (after.targeting) {
    const [was, is] = [shownAudience(before.targeting ?? {}), shownAudience(after.targeting)];
    if (placeKeys(was.places) !== placeKeys(is.places)) changes.push({ field: "places", before: was.places, after: is.places });
    if (was.ageMin !== is.ageMin || was.ageMax !== is.ageMax) changes.push({ field: "age", before: [was.ageMin, was.ageMax], after: [is.ageMin, is.ageMax] });
    if (was.gender !== is.gender) changes.push({ field: "gender", before: was.gender, after: is.gender });
    if (was.advantage !== is.advantage) changes.push({ field: "advantage", before: was.advantage, after: is.advantage });
    const [placed, places] = [shownPlacements(before.targeting ?? {}), shownPlacements(after.targeting)];
    if (canonical(placed) !== canonical(places)) changes.push({ field: "placements", before: placed, after: places });
  }
  for (const field of ["text", "headline", "description", "button", "link"] as const) {
    if (after[field] !== undefined && (before[field] ?? null) !== after[field]) changes.push({ field, before: before[field] ?? null, after: after[field] });
  }
  if (after.form && before.form?.id !== after.form.id) changes.push({ field: "form", before: before.form ?? null, after: after.form });
  const { video_data } = record(before.creative?.object_story_spec);
  if (after.video) changes.push({ field: "video", before: video_data ? String(record(video_data).video_id) : null, after: after.video });
  if (after.picture) changes.push({ field: after.video || video_data ? "cover" : "picture", before: null, after: after.picture });
  return changes;
}

/** The changes a history row of field `edit` records (its before and after texts); [] when they cannot be read. */
export function recordedChanges(before: string, after: string): EditChange[] {
  try {
    return changesBetween(record(JSON.parse(before)), record(JSON.parse(after)));
  } catch {
    return [];
  }
}
