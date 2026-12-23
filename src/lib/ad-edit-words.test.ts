import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import type { ChangeT } from "./ad-change-text";
import { LINK_CTAS } from "./ad-content";
import { BID_STRATEGIES, type EditChange, type Place, PLACEMENTS } from "./ad-edit-text";
import { buttonText, changeLines, placementsText, rowChanges, type Words } from "./ad-edit-words";
import { LEAD_CTAS } from "./ad-publish-plan";

const words = (locale: "pl" | "en"): Words => ({
  t: createTranslator({ locale, messages: locale === "pl" ? pl : en, namespace: "changes" }) as unknown as ChangeT,
  format: createFormatter({ locale, timeZone: "Europe/Warsaw" }),
  locale,
});
// Intl puts no-break spaces into amounts and dates.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");
const one = (locale: "pl" | "en", change: EditChange, currency = "PLN") => {
  const [line] = changeLines(words(locale), [change], currency);
  return [line.label, plain(line.before), plain(line.after)];
};
const place = (over: Partial<Place>): Place => ({ kind: "city", key: "1", name: "Kraków", country: "PL", radius: null, ...over });

describe("changeLines (feature 022: the review, the history, email and Slack)", () => {
  it("shows a time as the ad account's clock has it, whatever the reader's zone", () => {
    expect(one("en", { field: "end", before: null, after: "2026-07-01T23:30" })).toEqual(["End", "no end date", "Jul 1, 2026, 11:30 PM"]);
    expect(one("pl", { field: "start", before: "2026-12-24T08:00", after: null })).toEqual(["Początek", "24 gru 2026, 08:00", "od razu"]);
  });

  it("names the bid strategy and its limit, money in the account's currency", () => {
    const capped = { strategy: "COST_CAP", amount: "12.50", roas: null } as const;
    expect(one("pl", { field: "bid", before: { strategy: "LOWEST_COST_WITHOUT_CAP", amount: null, roas: null }, after: capped })).toEqual(["Stawka", "Najwięcej wyników", "Docelowy koszt wyniku: 12,50 zł"]);
    expect(one("en", { field: "bid", before: null, after: { strategy: "LOWEST_COST_WITH_MIN_ROAS", amount: null, roas: "2.5" } })[2]).toBe("Minimum return on ad spend (ROAS): 2.5");
  });

  it("names countries in the reader's language and gives a city its radius", () => {
    const change: EditChange = { field: "places", before: [place({ kind: "country", key: "DE", name: "Germany", country: "DE" })], after: [place({ radius: 25 }), place({ kind: "zip", key: "PL:30-001", name: "30-001" })] };
    expect(one("pl", change)).toEqual(["Miejsca", "Niemcy", "Kraków +25 km, kod 30-001"]);
    expect(one("en", change)[1]).toBe("Germany");
  });

  it("says that the upper age limit has no end at 65", () => {
    expect(one("en", { field: "age", before: [18, 65], after: [25, 44] })).toEqual(["Age", "18–65+", "25–44"]);
  });
});

describe("an ad's content", () => {
  it("names every button the form offers in both languages, and shows another one as Meta's code reads", () => {
    for (const locale of ["pl", "en"] as const) {
      const { t } = words(locale);
      const names = [...new Set([...LINK_CTAS, ...LEAD_CTAS])].map((code) => buttonText(t, code));
      expect(names.every((name) => !/_|changes\.|^[A-Z ]+$/.test(name))).toBe(true);
    }
    expect(one("pl", { field: "button", before: "SHOP_NOW", after: "BOOK_NOW" })).toEqual(["Przycisk", "Kup teraz", "Book now"]);
  });

  it("shows a missing text, a form by its name and a picture without its id", () => {
    expect(one("pl", { field: "description", before: "Opis", after: null })).toEqual(["Opis", "Opis", "brak"]);
    expect(one("en", { field: "form", before: { id: "1", name: "Winter" }, after: { id: "2", name: "Spring" } })).toEqual(["Form", "Winter", "Spring"]);
    expect(one("en", { field: "picture", before: null, after: "0a1c0b6e-8d4a-4f6e-9a51-2b3c4d5e6f70" })).toEqual(["Picture", "the previous one", "a new one"]);
  });

  it("cuts a long text in the history, email and Slack, not in the review", () => {
    const sides = { before: JSON.stringify({ text: "a".repeat(900) }), after: JSON.stringify({ text: "b" }) };
    expect(rowChanges(words("en"), { objectType: "ad", field: "edit", currency: "PLN", ...sides })[0].length).toBeLessThan(260);
    expect(one("en", { field: "text", before: "a".repeat(900), after: "b" })[1]).toHaveLength(900);
  });
});

describe("placementsText", () => {
  const { t } = words("en");
  it("says automatic, a whole platform, single placements and what it cannot name, never a code", () => {
    expect(placementsText(t, null)).toBe("Automatic");
    const facebook = PLACEMENTS.facebook.map((p) => `facebook:${p}`);
    expect(placementsText(t, [...facebook, "instagram:story", "instagram:hologram"])).toBe("Facebook: all; Instagram: Stories; 1 other placement");
  });

  it("has a name for every placement and strategy in both languages", () => {
    for (const messages of [pl, en]) {
      const { positions, platforms, bids } = messages.changes.edit;
      const named = Object.fromEntries(Object.entries(positions).map(([platform, names]) => [platform, Object.keys(names).sort()]));
      expect(named).toEqual(Object.fromEntries(Object.entries(PLACEMENTS).map(([platform, codes]) => [platform, [...codes].sort()])));
      expect(Object.keys(platforms).sort()).toEqual(Object.keys(PLACEMENTS).sort());
      expect(Object.keys(bids).sort()).toEqual([...BID_STRATEGIES].sort());
    }
  });
});

describe("rowChanges", () => {
  const row = { objectType: "adset", before: "", after: "", currency: "PLN" } as const;
  it("tells archived from deleted and names a copy", () => {
    expect(rowChanges(words("en"), { ...row, field: "delete", before: "paused", after: "deleted" })).toEqual(["Deleted"]);
    expect(rowChanges(words("pl"), { ...row, field: "delete", before: "active", after: "archived" })).toEqual(["Zarchiwizowane"]);
    expect(rowChanges(words("en"), { ...row, field: "copy", before: '{"adsets":["1"],"ads":[]}', after: "Winter – copy" })).toEqual(["Copy named “Winter – copy”"]);
  });

  it("says that a lead form was created, not that it is paused, and that it was archived", () => {
    const form = { ...row, objectType: "form" } as const;
    expect(rowChanges(words("pl"), { ...form, field: "create", after: "{}" })).toEqual(["Utworzony"]);
    expect(rowChanges(words("en"), { ...row, field: "create", after: "{}" })).toEqual(["Created, paused"]);
    expect(rowChanges(words("pl"), { ...form, field: "delete", before: '{"page_id":"1","status":"active"}', after: "archived" })).toEqual(["Zarchiwizowany"]);
  });

  it("keeps an edit it cannot read out of the text", () => {
    expect(rowChanges(words("en"), { ...row, field: "edit", before: "{", after: "?" })).toEqual(["Settings edited"]);
  });

  it("still shows a budget as money", () => {
    expect(rowChanges(words("pl"), { ...row, field: "daily_budget", before: "15000", after: "30000" }).map(plain)).toEqual(["Budżet dzienny: 150,00 zł → 300,00 zł"]);
  });
});
