import { deflateSync } from "node:zlib";
import type { ReportData } from "@/lib/report/data";

/** Invented figures for reports (tests and samples only). */

export type TeamData = Extract<ReportData, { template: "team" }>;

const chunk = (type: string, data: Buffer) => {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, "latin1");
  data.copy(b, 8);
  return b;
};

/** A whole PNG of one colour that a reader can open. */
export function plainPng(width = 40, height = 40, [red, green, blue] = [0, 117, 90]) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.from([0, ...Array.from({ length: width }, () => [red, green, blue]).flat()]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

const day = (i: number) => new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10);
const of = (value: number | null, previous: number | null) => ({ value, previous, change: value === null || previous === null ? null : previous === 0 ? (value === 0 ? 0 : ("new" as const)) : (value - previous) / previous });
const round = (value: number) => Math.round(value * 100) / 100;

const CAMPAIGNS = [
  "Leady | Fotowoltaika | Mazowieckie", "Leady | Pompy ciepła | Łódź i okolice", "Remarketing, osoby z witryny (30 dni)", "Leady | Magazyny energii | cała Polska", "Audyt energetyczny domu, bezpłatna wycena",
  "Zasięg | Marka | jesień 2026", "Leady | Fotowoltaika | Śląsk", "Leady | Wymiana źródła ciepła, dofinansowanie",
];
const ADS = ["Rachunki niższe o połowę, wideo z klientem", "Karuzela: 4 kroki do własnego prądu", "Czy Twój dach się nadaje? Sprawdź w 2 minuty", "Zdjęcie ekipy, „Montaż w 3 dni”", "Dofinansowanie do 30 tys. zł, grafika", "Pani Ania z Łodzi opowiada o pompie ciepła"];

export function campaigns(count: number): TeamData["campaigns"] {
  return Array.from({ length: count }, (_, i) => {
    const otherGoal = i === 5;
    const spend = round(5200 / (1 + i * 0.6) + 37.4);
    const leads = otherGoal ? null : Math.max(0, Math.round(130 / (1 + i * 0.75)) - (i % 3));
    return {
      name: CAMPAIGNS[i % CAMPAIGNS.length] + (i < CAMPAIGNS.length ? "" : ` ${i + 1}`),
      spend,
      leads,
      cpl: leads ? round(spend / leads) : null,
      qualified: leads === null ? null : Math.round(leads * 0.4),
      won: leads === null ? null : Math.round(leads * 0.07),
      otherGoal,
      maxCpl: i % 3 === 0 ? 45 : null,
      verdict: otherGoal ? null : (["scale", "watch", "stop", "unknown"] as const)[i % 4],
    };
  });
}

/** A month of an invented solar company; `pictures` go to the ads in turn. */
export function reportSample(over: Partial<TeamData> = {}, pictures: Uint8Array[] = [plainPng()]): TeamData {
  const ads = (from: number, lane: "scale" | "stop"): TeamData["bestAds"] =>
    Array.from({ length: 3 }, (_, i) => {
      const leads = lane === "scale" ? 48 - i * 11 : i;
      const spend = lane === "scale" ? 1250.5 - i * 180 : 310.2 - i * 40;
      return { name: ADS[from + i], campaign: CAMPAIGNS[i], spend, leads, cpl: leads ? round(spend / leads) : null, picture: pictures.length ? pictures[(from + i) % pictures.length] : null, verdict: lane };
    });
  return {
    template: "team",
    locale: "pl",
    account: { name: "Słoneczny Dach Sp. z o.o.", currency: "PLN" },
    period: { since: "2026-11-01", until: "2026-11-30" },
    previous: { since: "2026-10-02", until: "2026-10-31" },
    leadsMissing: null,
    compared: true,
    untilNow: false,
    tooEarly: false,
    headline: {
      spend: of(14870.35, 13120.8),
      leads: of(412, 338),
      cpl: of(36.09, 38.82),
      qualified: of(167, 129),
      won: of(29, 24),
      revenue: of(486500, 401200),
      roasLeads: of(32.72, 30.58),
      roasPurchases: of(null, null),
      reach: of(184320, 171900),
      frequency: of(2.41, 2.18),
      uniqueOutboundCtr: of(0.0132, 0.0141),
    },
    series: { unit: "day", points: Array.from({ length: 30 }, (_, i) => ({ date: day(i), spend: round(495 + 160 * Math.sin(i / 2.4) + (i % 7 === 6 ? -190 : 0) + i * 3), leads: Math.max(0, Math.round(13 + 6 * Math.sin(i / 2.1) + (i % 7 === 6 ? -7 : 0))) })) },
    summary: "W listopadzie kampanie przyniosły 412 leadów, o 74 więcej niż miesiąc wcześniej, a jeden lead kosztował średnio 36,09 zł, czyli o 7% mniej.",
    comment: [
      "Najwięcej nowych kontaktów dała kampania fotowoltaiki na Mazowszu. Pomogło wideo z klientem, które pokazaliśmy w pierwszym tygodniu listopada: samo przyniosło 48 leadów.",
      "Koszt leada spadł, mimo że wydaliśmy więcej. Reklamy trafiały do osób, które wcześniej odwiedziły stronę, a formularz ma teraz o dwa pytania mniej.",
      "W grudniu pokażemy nowe zdjęcia z montażu i sprawdzimy ofertę magazynów energii w całej Polsce.",
    ],
    campaigns: campaigns(8),
    bestAds: ads(0, "scale"),
    weakestAds: ads(3, "stop"),
    segments: {
      placement: [
        { key: "facebook:feed", spend: 6210.4, results: 198, costPerResult: 31.37, enough: true },
        { key: "instagram:instagram_stories", spend: 3980.15, results: 104, costPerResult: 38.27, enough: true },
        { key: "instagram:instagram_reels", spend: 2754.2, results: 71, costPerResult: 38.79, enough: true },
        { key: "facebook:marketplace", spend: 1310.6, results: 32, costPerResult: 40.96, enough: true },
        { key: "audience_network:an_classic", spend: 615, results: 3, costPerResult: 205, enough: false },
      ],
      age: [
        { key: "25-34", spend: 2105.3, results: 41, costPerResult: 51.35, enough: true },
        { key: "35-44", spend: 5230.1, results: 162, costPerResult: 32.28, enough: true },
        { key: "45-54", spend: 4644.75, results: 139, costPerResult: 33.42, enough: true },
        { key: "55-64", spend: 2210.2, results: 59, costPerResult: 37.46, enough: true },
        { key: "65+", spend: 680, results: 7, costPerResult: 97.14, enough: false },
      ],
      gender: [
        { key: "male", spend: 8420.8, results: 249, costPerResult: 33.82, enough: true },
        { key: "female", spend: 6301.55, results: 156, costPerResult: 40.39, enough: true },
        { key: "unknown", spend: 148, results: 3, costPerResult: 49.33, enough: false },
      ],
    },
    resultsMixed: false,
    otherSpend: 1240.5,
    funnel: [
      { step: "impressions", count: 444210, rate: null, of: null, change: 0.18, worst: false },
      { step: "linkClicks", count: 6870, rate: 0.0155, of: "impressions", change: -0.04, worst: false },
      { step: "leads", count: 412, rate: 0.06, of: "linkClicks", change: 0.09, worst: false },
      { step: "meetings", count: 201, rate: 0.488, of: "leads", change: -0.12, worst: true },
      { step: "qualified", count: 167, rate: 0.405, of: "leads", change: 0.03, worst: false },
      { step: "won", count: 29, rate: 0.07, of: "leads", change: 0, worst: false },
    ],
    attention: [
      { name: CAMPAIGNS[2], why: "Koszt leada 61,20 zł, a maksymalny to 45,00 zł." },
      { name: ADS[3], why: "Wydała 310,20 zł i nie przyniosła żadnego leada." },
      { name: ADS[4], why: "Ta sama osoba widziała ją średnio 5,8 raza w tygodniu. Czas na nową grafikę." },
    ],
    brand: { logo: null, color: null },
    ...over,
  };
}

const LONG = "Kampania_Jesienna_2026_Leady_Fotowoltaika_".repeat(5).slice(0, 200);

/** Everything that makes a layout break at once: 60 campaigns, hostile names, unknown, zero and huge figures. */
export function worstSample(pictures: Uint8Array[] = []): TeamData {
  const base = reportSample({}, pictures);
  const names = [LONG, "x".repeat(200), "🔥 Wyprzedaż 👨‍👩‍👧 dla rodzin 🇵🇱 50% ❤️", "حملة الخريف لتوليد العملاء 2026", "קמפיין סתיו 2026 (ורשה)", "Zażółć gęślą jaźń ŻÓŁW", "\u202eodwrócona nazwa\u202c\u0000 z ukrytymi znakami", "冬季促销活动", "   ", "<b>https://zla.example/obraz.png</b>"];
  const many = campaigns(60).map((c, i) => ({ ...c, name: names[i] ?? c.name }));
  many[0] = { ...many[0], spend: 9_999_999.99, leads: 0, cpl: null, qualified: 0, won: 0 };
  many[1] = { ...many[1], spend: 1234567890123.45, leads: 98765432, cpl: 12500.03, qualified: 1234567, won: 999999 };
  many[2] = { ...many[2], spend: 0, leads: null, cpl: null, qualified: null, won: null, maxCpl: null, verdict: null };
  const headline = Object.fromEntries(Object.keys(base.headline).map((key, i) => [key, i % 3 === 0 ? { value: 1234567890123.45, previous: 0.01, change: 123456789012344 } : i % 3 === 1 ? { value: 0, previous: 0, change: 0 } : { value: null, previous: null, change: null }])) as TeamData["headline"];
  return {
    ...base,
    account: { name: LONG, currency: "PLN" },
    leadsMissing: "now",
    headline,
    series: { unit: "day", points: Array.from({ length: 45 }, (_, i) => ({ date: day(i), spend: i % 9 === 4 ? null : i === 20 ? 9_500_000 : 200_000 * (i % 5), leads: i < 20 ? null : i % 4 })) },
    summary: `Podsumowanie z bardzo długim słowem ${"a".repeat(180)} i emoji 🎉.`,
    comment: Array.from({ length: 12 }, (_, i) => `Akapit ${i + 1}. ${"Zażółć gęślą jaźń, a potem sprawdź wyniki jeszcze raz. ".repeat(6 + (i % 4))}`),
    campaigns: many,
    bestAds: names.map((name, i) => ({ name, campaign: names[(i + 1) % names.length], spend: i ? 1234567.89 : null, leads: i ? 12345 : null, cpl: i ? 100.01 : null, picture: i % 2 ? Buffer.from("not a picture") : (pictures[i % Math.max(1, pictures.length)] ?? null), verdict: null })),
    segments: { ...base.segments, placement: Array.from({ length: 30 }, (_, i) => ({ key: i % 2 ? `facebook:nowe_miejsce_${i}` : LONG.slice(0, 80), spend: i ? 10 : null, results: i ? 0 : null, costPerResult: null, enough: i % 2 === 0 })) },
    attention: Array.from({ length: 40 }, (_, i) => ({ name: names[i % names.length], why: "Koszt leada 61,20 zł, a maksymalny to 45,00 zł. ".repeat(1 + (i % 3)) })),
    brand: { logo: Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), color: "#ffe14d" },
  };
}
