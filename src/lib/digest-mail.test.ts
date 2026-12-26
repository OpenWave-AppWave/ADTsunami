import { createFormatter, createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { type Changes, type Figures, NOTHING_BOUGHT, ratios } from "@/lib/stats";
import { rankAds } from "./digest";
import { type DigestData, digestMail, digestSlack } from "./digest-mail";
import { breakdownRow as row } from "@/test/breakdown-row";

const render = (locale: "en" | "pl") => ({
  t: createTranslator({ locale, messages: locale === "en" ? en : pl }),
  format: createFormatter({ locale, timeZone: "Europe/Warsaw" }),
  baseUrl: "https://app.test",
});
const figures = (spend: number, leads: number, extra: Partial<Figures> = {}): Figures => {
  const of = { spend, leads, meetings: 0, qualified: 0, won: 0, revenue: 0, ...extra };
  const all = { wonValued: 0, linkClicks: 0, linksUnknown: 0, impressions: 0, clicks: 0, otherSpend: 0, contacted: 0, noShows: 0, inCrm: 0, unreachable: 0, disqualified: 0, lost: 0, otherCurrencyValues: 0, medianFirstContactS: null, medianToWonS: null, bought: of, ...of };
  return { ...all, ...ratios(all), showRate: null };
};
const changes = (of: Partial<Changes> = {}) => new Proxy(of, { get: (all, key) => all[key as keyof Changes] ?? null }) as Changes;
const png = Buffer.from("png");
// Intl separates currency codes and range dashes with non-breaking and thin spaces.
const plain = (s: string) => s.replace(/[\u00a0\u202f\u2009]/g, " ");

const data: DigestData = {
  kind: "weekly",
  period: { since: "2026-12-07", until: "2026-12-13" },
  currencies: [
    {
      currency: "PLN",
      now: figures(230, 3, { qualified: 1, won: 1, wonValued: 1, revenue: 1150 }),
      changes: changes({ spend: 0.15, leads: -0.25, cpl: 0.5333, revenue: "new" }),
      whole: true,
      best: [{ id: "7101", name: "Zima <karuzela>", spend: 110, leads: 2, image: { cid: "ad-7101@adtsunami", content: png, contentType: "image/png" } }],
      worst: [{ id: "7104", name: "Marka - film", spend: 30, leads: 0, image: null }],
    },
    { currency: "EUR", now: figures(50, 0), changes: changes({ spend: "new" }), whole: true, best: [], worst: [] },
  ],
  alerts: { count: 1, top: [{ kind: "cpl_above", subjectType: "account", subjectName: "Sklep Online", currency: "PLN", value: 115, threshold: 50, windowDays: 3 }] },
  uncontacted: 2,
  manager: { accounts: [], autopilot: [] },
  daysMissing: [],
  withoutBefore: [],
  withoutLeads: [],
  leadsUnread: [],
};

describe("digestMail", () => {
  it("reports each currency on its own with changes, best and worst ads, alerts and uncontacted leads", () => {
    const mail = digestMail(data, render("en"));
    const text = plain(mail.text);
    expect(plain(mail.subject)).toBe("Weekly report: Dec 7 – 13, 2026");
    for (const shown of ["Results in PLN", "Spend: PLN 230.00 (+15%)", "Leads: 3 (-25%)", "Cost per lead: PLN 76.67 (+53%)", "Revenue: PLN 1,150.00 (new)", "Results in EUR", "Spend: €50.00 (new)"]) {
      expect(text).toContain(shown);
    }
    expect(text).toContain("- Zima <karuzela>: Cost per lead PLN 55.00 · 2 leads · spend PLN 110.00");
    expect(text).toContain("- Marka - film: Cost per lead — · 0 leads · spend PLN 30.00");
    expect(text).toContain("Cost per lead above – Sklep Online: PLN 115.00 (threshold PLN 50.00)");
    expect(text).toContain("2 leads wait for a first contact.");
    expect(text).toContain("Open the dashboard: https://app.test/");
    // EUR spent without a deal value: no revenue line there.
    expect(text.split("Results in EUR")[1]).not.toContain("Revenue");
  });

  it("says whose leads cannot be read, in the mail and on Slack", () => {
    const line = "Sklep Online: 2 ads are not judged, because we cannot be sure we have all their leads.";
    expect(digestMail(data, render("en")).text).not.toContain("not judged");
    expect(digestMail({ ...data, leadsUnread: [{ account: "Sklep Online", ads: 2 }] }, render("en")).text).toContain(line);
    expect(digestSlack({ ...data, leadsUnread: [{ account: "Sklep Online", ads: 2 }] }, render("en"))).toContain(line);
  });

  it("names the accounts its figures or their changes leave out, and why, in the mail and on Slack", () => {
    const stopped = { account: "Sklep Online", gap: "end" as const, storedSince: "2026-01-01", syncedAt: new Date("2026-12-10T08:00:00Z"), whole: true };
    const partly: DigestData = { ...data, daysMissing: [stopped, { ...stopped, account: "Nowe", gap: "start", storedSince: "2026-12-09" }, { ...stopped, account: "Świeże", syncedAt: null }], withoutBefore: ["Klinika"], withoutLeads: ["Ogród"] };
    for (const text of [digestMail(partly, render("pl")).text, digestSlack(partly, render("pl"))].map(plain)) {
      for (const line of ["Bez konta Sklep Online: brak jego danych od 10 gru 2026, 09:00.", "Bez konta Nowe: nie mamy jego danych sprzed 9 gru 2026.", "Bez konta Świeże: nie ma jeszcze jego danych.", "Zmiany nie obejmują: Klinika. Nie mamy danych z poprzedniego okresu.", "Zmiany leadów i kosztów nie obejmują: Ogród. Nie znamy tam wszystkich leadów."]) expect(text).toContain(line);
      expect(text).toContain("230,00");
    }
  });

  it("gives no spend, cost or change where no account has every day, but the leads", () => {
    const missing: DigestData = { ...data, daysMissing: [{ account: "Sklep Online", gap: "end", storedSince: "2026-01-01", syncedAt: new Date("2026-12-10T08:00:00Z"), whole: false }], currencies: [{ ...data.currencies[0], now: { ...figures(90, 3), bought: NOTHING_BOUGHT, cpl: null }, changes: changes(), whole: false, best: [], worst: [] }] };
    const line = "Sklep Online: figures for part of this period are missing";
    const text = plain(digestMail(missing, render("en")).text);
    for (const shown of [line, "Spend: — (—)", "Leads: 3 (—)", "Cost per lead: — (—)"]) expect(text).toContain(shown);
    const slack = plain(digestSlack(missing, render("en")));
    for (const shown of [line, "Cost per lead — (—)"]) expect(slack).toContain(shown);
  });

  it("says how much went to something else than leads, which the cost of a lead leaves out", () => {
    const now = { ...figures(230, 3), otherSpend: 80, cpl: 50 };
    const text = plain(digestMail({ ...data, currencies: [{ ...data.currencies[0], now }] }, render("en")).text);
    expect(text).toContain("Cost per lead: PLN 50.00");
    expect(text).toContain("PLN 80.00 went to campaigns for something other than leads.");
  });

  it("embeds thumbnails by Content-ID once and escapes names in HTML", () => {
    const mail = digestMail(data, render("en"));
    expect(mail.images).toEqual([{ cid: "ad-7101@adtsunami", content: png, contentType: "image/png" }]);
    const items = mail.html.sections?.flatMap((s) => s.items ?? []);
    expect(items?.find((i) => i.title === "Zima <karuzela>")?.image).toBe("ad-7101@adtsunami");
  });

  it("speaks the member's language", () => {
    const mail = digestMail({ ...data, kind: "daily", period: { since: "2026-12-15", until: "2026-12-15" } }, render("pl"));
    expect(plain(mail.subject)).toBe("Raport dzienny: 15 gru 2026");
    expect(mail.text).toContain("2 leady czekają na pierwszy kontakt.");
  });

  it("carries no personal data: only counts, ad and account names", () => {
    const mail = digestMail(data, render("en"));
    const slack = digestSlack(data, render("en"));
    for (const out of [mail.text, JSON.stringify(mail.html), slack]) expect(out).not.toMatch(/@(?!adtsunami)|\+?\d{3}[ -]?\d{3}[ -]?\d{3}/);
  });

  it("lists open recommendations per account and the autopilot's changes, with a link to the manager", () => {
    const manager: DigestData["manager"] = {
      accounts: [{ name: "Sklep Online", counts: { pause_ad: 2, scale_budget: 1 } }],
      autopilot: [{ account: "Sklep Online", name: "Zimowa wyprzedaż", field: "daily_budget", before: "15000", after: "18000", currency: "PLN" }],
    };
    const text = plain(digestMail({ ...data, manager }, render("en")).text);
    expect(text).toContain("- Sklep Online: 2 × pause ad, 1 × scale");
    expect(text).toContain("- Autopilot – Sklep Online: Zimowa wyprzedaż, PLN 150.00 → PLN 180.00");
    expect(text).toContain("Manager plan: https://app.test/manager");
    expect(digestMail(data, render("en")).text).not.toContain("AI manager");
  });

  it("says so when nothing was spent", () => {
    const mail = digestMail({ ...data, currencies: [], alerts: { count: 0, top: [] }, uncontacted: 0 }, render("en"));
    expect(mail.text).toContain("No tracked ad account had spend or leads in this period.");
    expect(mail.text).toContain("No open alerts");
  });
});

describe("digestSlack", () => {
  it("is the same figures in a short message with escaped names", () => {
    const slack = plain(digestSlack(data, render("en")));
    expect(slack).toMatch(/^\*Weekly summary: Dec 7 – 13, 2026\*\n/);
    expect(slack).toContain("*PLN*: Spend PLN 230.00 (+15%)");
    expect(slack).toContain("<https://app.test/|Open the dashboard>");
  });
});


describe("rankAds", () => {
  it("best: lowest cost per lead with a lead; worst: spend of at least twice the average, no lead first", () => {
    // 300 spent for 6 leads: average 50, so the worst list needs at least 100 spent.
    const rows = [row("a", 40, 2), row("b", 120, 1), row("c", 100, 0), row("d", 30, 3), row("e", 10, 0), row("f", 60, 1)];
    const { best, worst } = rankAds(rows, 300, 6);
    expect(best.map((r) => r.key)).toEqual(["d", "a", "f"]);
    expect(worst.map((r) => r.key)).toEqual(["c", "b"]);
    // A paused ad with a late lead is not the cheapest.
    expect(rankAds([...rows, row("late", 0, 2)], 300, 8).best.map((r) => r.key)).toEqual(["d", "a", "f"]);
  });

  it("without any lead, the ads that spent most are the ones to look at", () => {
    const { best, worst } = rankAds([row("a", 10, 0), row("b", 30, 0), row("c", 0, 0)], 40, 0);
    expect(best).toEqual([]);
    expect(worst.map((r) => r.key)).toEqual(["b", "a"]);
  });
});
