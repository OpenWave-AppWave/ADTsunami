import { describe, expect, it } from "vitest";
import { momentOf, mergeTargeting, planEdit, shownForm } from "./ad-edit";
import { type EditValues, recordedChanges, shownAudience, shownPlacements } from "./ad-edit-text";
import { type EditableObject, parseEditable, parseTree } from "./ad-object";

const context = { currency: "PLN", timeZone: "Europe/Warsaw" };
const NOW = Date.parse("2026-12-23T12:00:00Z");

// An ad set as Meta sends it, with much that the form does not show.
const TARGETING = {
  age_min: 25,
  age_max: 45,
  genders: [2],
  geo_locations: {
    countries: ["DE"],
    cities: [
      { key: "2657", name: "Poznań", country: "PL", region: "Greater Poland", region_id: "3131", radius: 10, distance_unit: "mile" },
      { key: "2658", name: "Kraków", country: "PL", radius: 20, distance_unit: "kilometer" },
    ],
    custom_locations: [{ latitude: 52.4, longitude: 16.9, radius: 5, distance_unit: "kilometer" }],
    location_types: ["home", "recent"],
  },
  excluded_geo_locations: { regions: [{ key: "3132" }] },
  flexible_spec: [{ interests: [{ id: "6003", name: "Gardening" }, { id: "6004", name: "Home" }] }],
  custom_audiences: [{ id: "238" }],
  excluded_custom_audiences: [{ id: "239" }],
  brand_safety_content_filter_levels: ["FACEBOOK_STANDARD"],
  publisher_platforms: ["facebook", "instagram", "whatsapp"],
  facebook_positions: ["feed", "story"],
  instagram_positions: ["stream"],
  whatsapp_positions: ["status"],
  device_platforms: ["mobile"],
  targeting_automation: { advantage_audience: 0, individual_setting: { age: 0 } },
};
const adset = (more = {}) =>
  parseEditable({
    id: "8101",
    name: "Polska 25-45",
    account_id: "1001",
    campaign_id: "9001",
    status: "ACTIVE",
    daily_budget: "5000",
    lifetime_budget: "0",
    bid_strategy: "COST_CAP",
    bid_amount: 1250,
    start_time: "2026-11-01T00:00:00+0100",
    end_time: "2027-01-31T23:59:00+0100",
    targeting: TARGETING,
    campaign: { id: "9001", name: "Zima" },
    ...more,
  }) as EditableObject;
const valuesOf = (live: EditableObject) => shownForm(live, "adset", context, NOW).values;
const audienceOf = (values: EditValues) => values.audience as NonNullable<EditValues["audience"]>;
const plan = (live: EditableObject, change: (values: EditValues) => Partial<EditValues>) => planEdit(live, "adset", context, { ...valuesOf(live), ...change(valuesOf(live)) }, NOW);

describe("the form (what Meta has now)", () => {
  it("shows the settings on the account's clock, in major units and km, and counts what it does not show", () => {
    const shown = shownForm(adset(), "adset", context, NOW);
    expect(shown.values).toEqual({
      name: "Polska 25-45",
      start: "2026-11-01T00:00",
      end: "2027-01-31T23:59",
      bid: { strategy: "COST_CAP", amount: "12.50", roas: null },
      audience: {
        places: [
          { kind: "country", key: "DE", name: "DE", country: "DE", radius: null },
          { kind: "city", key: "2657", name: "Poznań", country: "PL", radius: 16 },
          { kind: "city", key: "2658", name: "Kraków", country: "PL", radius: 20 },
        ],
        ageMin: 25,
        ageMax: 45,
        gender: "women",
        advantage: false,
      },
      placements: ["facebook:feed", "facebook:story", "instagram:stream"],
    });
    expect(shown.can).toEqual({ start: false, end: true, endRemovable: true, bid: "full", audience: true, placements: true });
    expect(shown.kept).toEqual({ interests: 2, audiences: 1, excluded: 2, otherPlaces: 1, otherPlacements: 1 });
  });

  it("says who holds the bid: the ad set with its budget, the campaign with its own", () => {
    const under = (strategy: string, more = {}) => shownForm(adset({ daily_budget: "0", campaign: { id: "9001", daily_budget: "9000", bid_strategy: strategy }, ...more }), "adset", context, NOW);
    expect(under("LOWEST_COST_WITH_BID_CAP")).toMatchObject({ values: { bid: { strategy: "LOWEST_COST_WITH_BID_CAP", amount: "12.50" } }, can: { bid: "amount" } });
    expect(under("LOWEST_COST_WITHOUT_CAP")).toMatchObject({ values: { bid: { strategy: "LOWEST_COST_WITHOUT_CAP", amount: null } }, can: { bid: "none" } });
    expect(under("LOWEST_COST_WITH_MIN_ROAS", { bid_amount: undefined, bid_constraints: { roas_average_floor: "25000" } })).toMatchObject({ values: { bid: { roas: "2.5" } }, can: { bid: "amount" } });
    const campaign = (more: object) => shownForm(parseEditable({ id: "9001", name: "Zima", account_id: "1001", status: "ACTIVE", ...more }) as EditableObject, "campaign", context, NOW);
    expect(campaign({ daily_budget: "9000", bid_strategy: "COST_CAP" }).can).toEqual({ start: false, end: false, endRemovable: false, bid: "release", audience: false, placements: false });
    expect(campaign({ daily_budget: "9000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" }).can.bid).toBe("none");
    expect(campaign({ daily_budget: "0" })).toMatchObject({ values: { bid: null, audience: null, placements: null }, can: { bid: "none" } });
  });

  it("leaves a spec alone that it could not send back as it was", () => {
    expect(adset({ targeting: { ...TARGETING, custom_audiences: [{ id: 23_800_000_000_000_001 }] } }).targeting).toBeNull();
    expect(shownForm(adset({ targeting: undefined }), "adset", context, NOW).can).toMatchObject({ audience: false, placements: false });
  });
});

describe("the end of an ad set that has ended", () => {
  const ended = { end_time: "2026-12-01T00:00:00+0100" };
  it("moves only once the ad set is paused: a later end, or none, would make it spend again", () => {
    for (const end of ["2027-01-31T23:59", null]) {
      expect(plan(adset(ended), () => ({ end }))).toEqual({ error: "ended_active" });
      expect(plan(adset({ ...ended, status: "PAUSED" }), () => ({ end }))).toHaveProperty("after.end");
    }
    // One that still runs, and another setting of one that ended.
    expect(plan(adset(), () => ({ end: "2027-02-28T23:59" }))).toHaveProperty("after.end");
    expect(plan(adset(ended), () => ({ name: "Nowa" }))).toEqual({ before: { name: "Polska 25-45" }, after: { name: "Nowa" } });
  });
});

describe("mergeTargeting", () => {
  const audience = shownAudience(TARGETING);
  const placements = shownPlacements(TARGETING);

  it("changes nothing when nothing is asked for: miles stay miles, a whole platform stays whole", () => {
    expect(JSON.stringify(mergeTargeting(TARGETING, audience, placements))).toBe(JSON.stringify(TARGETING));
    const whole = { publisher_platforms: ["instagram", "facebook"], facebook_positions: ["story", "feed"] };
    expect(mergeTargeting(whole, shownAudience(whole), shownPlacements(whole))).toEqual(whole);
  });

  it("does not spell out a platform that has all its places, so none unknown here gets lost", () => {
    const whole = { publisher_platforms: ["facebook"], geo_locations: { countries: ["PL"] } };
    const shown = shownPlacements(whole) as string[];
    expect(mergeTargeting(whole, shownAudience(whole), [...shown, "instagram:stream"])).toEqual({ ...whole, publisher_platforms: ["facebook", "instagram"], instagram_positions: ["stream"] });
    expect(mergeTargeting(whole, shownAudience(whole), shown.slice(1))).toMatchObject({ publisher_platforms: ["facebook"], facebook_positions: shown.slice(1).map((c) => c.split(":")[1]) });
  });

  it("writes only the places that changed, in km, and carries the rest along", () => {
    const places = [{ ...audience.places[1] }, { ...audience.places[2], radius: 40 }, { kind: "region" as const, key: "3131", name: "Wielkopolskie", country: "PL", radius: null }];
    const next = mergeTargeting(TARGETING, { ...audience, places }, placements);
    expect(next).toEqual({
      ...TARGETING,
      geo_locations: {
        cities: [TARGETING.geo_locations.cities[0], { key: "2658", name: "Kraków", country: "PL", radius: 40, distance_unit: "kilometer" }],
        regions: [{ key: "3131", name: "Wielkopolskie" }],
        custom_locations: TARGETING.geo_locations.custom_locations,
        location_types: ["home", "recent"],
      },
    });
    expect(mergeTargeting(TARGETING, { ...audience, places: [{ ...audience.places[1], radius: null }] }, placements).geo_locations).toMatchObject({ cities: [{ key: "2657", name: "Poznań", country: "PL", region: "Greater Poland", region_id: "3131" }] });
  });

  it("turns gender and Advantage+ audience, with its suggested ages, on and off", () => {
    expect(mergeTargeting(TARGETING, { ...audience, gender: "all" }, placements)).not.toHaveProperty("genders");
    const on = mergeTargeting(TARGETING, { ...audience, advantage: true, ageMin: 20, ageMax: 65 }, placements);
    expect(on).toMatchObject({ age_min: 20, age_max: 65, targeting_automation: { advantage_audience: 1, individual_setting: { age: 0 } } });
    const suggested = { ...on, age_range: [30, 50] };
    expect(mergeTargeting(suggested, shownAudience(suggested), placements)).toEqual(suggested);
    expect(mergeTargeting(suggested, { ...shownAudience(suggested), advantage: false }, placements)).not.toHaveProperty("age_range");
  });

  it("picks placements, keeps the ones it does not show, and gives them all up for automatic", () => {
    const next = mergeTargeting(TARGETING, audience, ["instagram:story", "instagram:stream", "threads:threads_stream"]);
    expect(next).toMatchObject({ publisher_platforms: ["whatsapp", "instagram", "threads"], instagram_positions: ["stream", "story"], threads_positions: ["threads_stream"], whatsapp_positions: ["status"], device_platforms: ["mobile"] });
    expect(next).not.toHaveProperty("facebook_positions");
    const automatic = mergeTargeting(TARGETING, audience, null);
    expect(Object.keys(automatic).filter((k) => k.includes("p") && (k.endsWith("_positions") || k === "publisher_platforms"))).toEqual([]);
    expect(automatic).toMatchObject({ device_platforms: ["mobile"], custom_audiences: TARGETING.custom_audiences });
    expect(shownPlacements(automatic)).toBeNull();
  });
});

describe("planEdit", () => {
  it("records only what changed, both sides, so the history reads the same", () => {
    const planned = plan(adset(), (v) => ({ name: " Nowa ", end: "2027-02-28T12:00", bid: { strategy: "COST_CAP", amount: "15,5", roas: null }, audience: { ...audienceOf(v), ageMax: 55 } }));
    if ("error" in planned) throw new Error(planned.error);
    expect(planned.after).toEqual({ name: "Nowa", end: "2027-02-28T12:00:00+01:00", bid: { strategy: "COST_CAP", amount: "15.50", roas: null }, targeting: { ...TARGETING, age_max: 55 } });
    expect(planned.before).toEqual({ name: "Polska 25-45", end: "2027-01-31T23:59:00+01:00", bid: { strategy: "COST_CAP", amount: "12.50", roas: null }, targeting: TARGETING });
    expect(recordedChanges(JSON.stringify(planned.before), JSON.stringify(planned.after))).toEqual([
      { field: "name", before: "Polska 25-45", after: "Nowa" },
      { field: "end", before: "2027-01-31T23:59", after: "2027-02-28T12:00" },
      { field: "bid", before: { strategy: "COST_CAP", amount: "12.50", roas: null }, after: { strategy: "COST_CAP", amount: "15.50", roas: null } },
      { field: "age", before: [25, 45], after: [25, 55] },
    ]);
    expect(recordedChanges("{", "x")).toEqual([]);
  });

  it("says when nothing changed, also when a value was only typed differently", () => {
    expect(plan(adset(), () => ({}))).toEqual({ error: "nothing_changed" });
    expect(plan(adset(), () => ({ bid: { strategy: "COST_CAP", amount: "12,5", roas: null } }))).toEqual({ error: "nothing_changed" });
  });

  it.each<[string, (v: EditValues) => Partial<EditValues>, object]>([
    ["name_invalid", () => ({ name: "  " }), {}],
    ["start_passed", () => ({ start: "2027-01-01T00:00" }), {}],
    ["start_in_past", () => ({ start: "2026-12-01T00:00" }), { start_time: "2027-01-05T00:00:00+0100" }],
    ["date_invalid", () => ({ end: "2027-03-28T02:30" }), {}],
    ["end_too_early", () => ({ end: "2026-12-01T00:00" }), {}],
    ["end_too_early", () => ({ start: "2027-02-05T00:00" }), { start_time: "2027-01-05T00:00:00+0100" }],
    ["end_required", () => ({ end: null }), { daily_budget: "0", lifetime_budget: "90000" }],
    ["end_required", () => ({ end: null }), { daily_budget: "0", campaign: { id: "1", lifetime_budget: "90000" } }],
    ["bid_invalid", () => ({ bid: { strategy: "COST_CAP", amount: null, roas: null } }), {}],
    ["bid_invalid", () => ({ bid: { strategy: "LOWEST_COST_WITH_MIN_ROAS", amount: null, roas: "1001" } }), {}],
    ["bid_not_here", () => ({ bid: { strategy: "COST_CAP", amount: "5", roas: null } }), { daily_budget: "0", campaign: { id: "1", daily_budget: "9000", bid_strategy: "LOWEST_COST_WITH_BID_CAP" } }],
    ["place_required", (v) => ({ audience: { ...audienceOf(v), places: [] } }), { targeting: { geo_locations: { countries: ["PL"] } } }],
    ["radius_invalid", (v) => ({ audience: { ...audienceOf(v), places: audienceOf(v).places.map((p) => (p.key === "2658" ? { ...p, radius: 5 } : p)) } }), {}],
    ["age_invalid", (v) => ({ audience: { ...audienceOf(v), ageMin: 50 } }), {}],
    ["age_advantage", (v) => ({ audience: { ...audienceOf(v), advantage: true } }), {}],
    ["placement_required", () => ({ placements: [] }), { targeting: { geo_locations: { countries: ["PL"] }, publisher_platforms: ["facebook"], facebook_positions: ["feed"] } }],
    ["invalid", () => ({ placements: ["facebook:billboard"] }), {}],
    ["edit_unreadable", () => ({ audience: shownAudience(TARGETING) }), { targeting: undefined }],
  ])("refuses with %s", (error, change, more) => {
    expect(plan(adset(more), change)).toEqual({ error });
  });

  it("lets a campaign drop its bid limit and nothing else", () => {
    const live = parseEditable({ id: "9001", name: "Zima", account_id: "1001", status: "ACTIVE", daily_budget: "9000", bid_strategy: "COST_CAP" }) as EditableObject;
    const values = shownForm(live, "campaign", context, NOW).values;
    const none = { strategy: "LOWEST_COST_WITHOUT_CAP" as const, amount: null, roas: null };
    expect(planEdit(live, "campaign", context, { ...values, bid: none }, NOW)).toEqual({ before: { bid: { strategy: "COST_CAP", amount: null, roas: null } }, after: { bid: none } });
    expect(planEdit(live, "campaign", context, { ...values, bid: { strategy: "LOWEST_COST_WITH_BID_CAP", amount: "5", roas: null } }, NOW)).toEqual({ error: "bid_not_here" });
  });

  it("keeps the end when it goes, and an ad set's limit under its campaign's strategy", () => {
    expect(plan(adset(), () => ({ end: null }))).toEqual({ before: { end: "2027-01-31T23:59:00+01:00" }, after: { end: null } });
    expect(plan(adset({ daily_budget: "0", campaign: { id: "1", daily_budget: "9000", bid_strategy: "COST_CAP" } }), () => ({ bid: { strategy: "COST_CAP", amount: "20", roas: null } }))).toMatchObject({ after: { bid: { amount: "20.00" }, limitOnly: true } });
  });
});

describe("momentOf", () => {
  it("reads the account's clock across the change of time, and refuses the hour that is skipped", () => {
    expect(new Date(momentOf("2027-01-10T08:00", "Europe/Warsaw") ?? 0).toISOString()).toBe("2027-01-10T07:00:00.000Z");
    expect(new Date(momentOf("2027-07-10T08:00", "Europe/Warsaw") ?? 0).toISOString()).toBe("2027-07-10T06:00:00.000Z");
    expect(new Date(momentOf("2027-01-10T08:00", "America/St_Johns") ?? 0).toISOString()).toBe("2027-01-10T11:30:00.000Z");
    expect(momentOf("2027-03-28T02:30", "Europe/Warsaw")).toBeNull();
    expect(momentOf("2027-02-31T10:00", "UTC")).toBeNull();
  });
});

describe("parseTree (what a copy copies)", () => {
  it("leaves out archived and deleted ad sets with their ads, and says when Meta had more", () => {
    const tree = parseTree({
      id: "9001",
      name: "Zima",
      account_id: "1001",
      status: "PAUSED",
      adsets: { data: [{ id: "81", status: "ACTIVE", end_time: "2020-01-01T00:00:00+0000" }, { id: "82", status: "ARCHIVED" }] },
      ads: { data: [{ id: "71", adset_id: "81", status: "PAUSED", effective_status: "ADSET_PAUSED" }, { id: "72", adset_id: "81", status: "DELETED" }, { id: "73", adset_id: "82", status: "ACTIVE" }], paging: { next: "https://graph.facebook.com/x" } },
    });
    expect(tree).toEqual({ name: "Zima", accountId: "1001", status: "paused", adsets: ["81"], ads: [{ id: "71", name: null, adsetId: "81", on: false, delivery: "ADSET_PAUSED", ended: true }], more: true });
    // Read as an ad set: its own end counts, and Meta writes the epoch for none.
    for (const [end_time, ended] of [[undefined, false], ["1970-01-01T00:00:00+0000", false], ["2099-01-01T00:00:00+0000", false], ["2020-01-01T00:00:00+0000", true]] as const) {
      expect(parseTree({ id: "81", status: "ACTIVE", end_time, ads: { data: [{ id: "71", adset_id: "81", status: "PAUSED" }] } })).toMatchObject({ adsets: [], ads: [{ id: "71", adsetId: "81", delivery: null, ended }], more: false });
    }
  });
});
