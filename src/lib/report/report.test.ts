import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { sampleJpeg, sampleWebp } from "@/test/media-samples";
import { flat, pdfPages } from "@/test/pdf-text";
import { campaigns, plainPng, reportSample, type TeamData, worstSample } from "@/test/report-sample";
import { markColor } from "./color";
import { clientReport, type ReportData, teamReport } from "./data";
import { drawable } from "./picture";
import { renderReport } from "./render";

// The bundle the image runs is what is tested: fonts, tables and the thread are all in it.
vi.setConfig({ testTimeout: 60_000 });
const out = mkdtempSync(join(tmpdir(), "report-"));
const thread = join(out, "report.mjs");
beforeAll(() => void execFileSync("pnpm", ["build:server", `--outdir=${out}`], { stdio: "ignore" }), 60_000);
afterAll(() => rmSync(out, { recursive: true }));

const pagesOf = async (data: ReportData) => pdfPages(await renderReport(data, { thread }));
/** The same frozen figures for the client: the caller may hand over everything it has. */
const forClient = (data: TeamData) => ({ ...data, template: "client" as const });
const bare = (over: Partial<TeamData> = {}) => reportSample({ bestAds: [], weakestAds: [], comment: [], attention: [], funnel: [], segments: { placement: [], age: [], gender: [] }, ...over }, []);
const unknown = { value: null, previous: null, change: null };
const headline = (figure: TeamData["headline"]["spend"]) => Object.fromEntries(Object.keys(bare().headline).map((key) => [key, figure])) as TeamData["headline"];

function paths(schema: z.ZodType, at = ""): string[] {
  if (schema instanceof z.ZodObject) return Object.entries(schema.shape).flatMap(([key, value]) => paths(value as z.ZodType, at ? `${at}.${key}` : key));
  if (schema instanceof z.ZodNullable && schema.unwrap() instanceof z.ZodArray) return paths(schema.unwrap() as z.ZodType, at);
  if (schema instanceof z.ZodArray) return paths(schema.element as z.ZodType, `${at}[]`);
  return [at];
}

describe.concurrent("what a client may see", () => {
  it("is exactly this list", () => {
    const figures = ["spend", "leads", "cpl", "qualified", "won", "revenue", "roasLeads", "roasPurchases", "reach", "frequency", "uniqueOutboundCtr"];
    const segment = ["key", "spend", "results", "costPerResult", "enough"];
    expect(paths(clientReport)).toEqual([
      "template",
      "locale",
      ...["account.name", "account.currency", "period.since", "period.until", "previous.since", "previous.until", "leadsMissing", "compared", "untilNow", "tooEarly"],
      ...figures.flatMap((name) => ["value", "previous", "change"].map((part) => `headline.${name}.${part}`)),
      ...["series.unit", "series.points[].date", "series.points[].spend", "series.points[].leads", "summary", "comment[]"],
      ...["name", "spend", "leads", "cpl", "qualified", "won", "otherGoal"].map((key) => `campaigns[].${key}`),
      ...["name", "campaign", "spend", "leads", "cpl", "picture"].map((key) => `bestAds[].${key}`),
      ...["placement", "age", "gender"].flatMap((dimension) => segment.map((key) => `segments.${dimension}[].${key}`)),
      "resultsMixed[]",
      "otherSpend",
      ...["brand.logo", "brand.color"],
    ]);
  });

  it("holds nothing the team's report adds", async () => {
    const own = paths(teamReport).filter((path) => !paths(clientReport).includes(path));
    expect(own).toEqual(["campaigns[].maxCpl", "campaigns[].verdict", "bestAds[].verdict", ...["name", "campaign", "spend", "leads", "cpl", "picture", "verdict"].map((key) => `weakestAds[].${key}`), ...["step", "count", "rate", "of", "change", "worst"].map((key) => `funnel[].${key}`), "attention[].name", "attention[].why", "changedAds"]);

    const base = reportSample();
    const team = {
      ...base,
      campaigns: base.campaigns.map((c) => ({ ...c, maxCpl: 987.65, note: "SEKRET-NOTATKA" })),
      weakestAds: base.weakestAds.map((a) => ({ ...a, name: "SEKRET-SLABA" })),
      attention: [{ name: "SEKRET-UWAGA", why: "SEKRET-POWOD" }],
      funnel: base.funnel.map((s) => (s.step === "impressions" ? { ...s, count: 7654321 } : s)),
      autopilot: "SEKRET-AUTOPILOT",
      author: "SEKRET-OSOBA",
    };
    const teamOnly = ["987,65", "SEKRET-SLABA", "SEKRET-UWAGA", "SEKRET-POWOD", "7 654 321", "Maks. CPL", "Werdykt", "Skaluj", "Obserwuj", "Wstrzymaj", "Najsłabsze reklamy", "Wymaga uwagi", "Od wyświetlenia do sprzedaży", "Wersja dla zespołu"];
    const [client, forTeam] = (await Promise.all([pagesOf(forClient(team)), pagesOf(team)])).map((pages) => flat(pages.join("\n")));
    for (const words of teamOnly) {
      expect(forTeam).toContain(words);
      expect(client).not.toContain(words);
    }
    for (const text of [client, forTeam]) expect(text).not.toMatch(/SEKRET-(NOTATKA|AUTOPILOT|OSOBA)/);
  });
});

describe.concurrent("the pages", () => {
  it("have the account, the period, the figures and their numbers, in both languages", async () => {
    const pl = await pagesOf(forClient(reportSample()));
    expect(pl.length).toBeGreaterThanOrEqual(4);
    expect(pl.length).toBeLessThanOrEqual(6);
    expect(flat(pl[0])).toMatch(/Raport z kampanii reklamowychSłoneczny Dach Sp. z o.o.1–30 listopada 2026/);
    for (const text of ["14 870,35 zł", "412", "36,09 zł", "486 500,00 zł", "32,72×", "184 320", "1,32%"]) expect(flat(pl[1])).toContain(text);
    pl.slice(1).forEach((page, i) => expect(flat(page)).toContain(`Strona ${i + 2} z ${pl.length}`));

    const en = flat((await pagesOf(forClient(reportSample({ locale: "en" })))).join("\n"));
    for (const text of ["Ad campaign report", "PLN 14,870.35", "Cost per lead (CPL)", "better", "Page 2 of", "What these words mean"]) expect(en).toContain(text);
  });

  it("call a falling cost per lead better and a rising one worse", async () => {
    const cpl = async (change: number) => flat((await pagesOf(bare({ headline: { ...headline(unknown), cpl: { value: 30, previous: 33, change } } })))[1]);
    expect(await cpl(-0.2)).toMatch(/30,00 zł−20%lepiej/);
    expect(await cpl(0.2)).toMatch(/30,00 zł\+20%gorzej/);
  });

  it("call a change under 5% neither better nor worse, as the sentence at the top", async () => {
    const leads = async (change: number) => flat((await pagesOf(bare({ headline: { ...headline(unknown), leads: { value: 241, previous: 249, change } } })))[1]);
    expect(await leads(-0.032)).toMatch(/241−3,2%wcześniej 249/);
    expect(await leads(-0.05)).toMatch(/241−5%gorzej/);
  });

  it("say how the figures were counted where it is not what one expects", async () => {
    const page = async (over: Partial<TeamData>) => (await pagesOf(forClient(reportSample(over)))).map(flat);
    const usual = await page({});
    expect(usual[0]).toContain("W porównaniu z okresem");
    expect(usual[1]).toMatch(/1 240,50 zł poszło na kampanie o innym celu niż leady\. ?Koszt leada ich nie obejmuje/);
    expect(usual[1]).toContain("po tym samym czasie");
    expect(usual.join("")).not.toMatch(/Pierwszy tydzień|z każdej wydanej złotówki/);
    const alone = await page({ compared: false, otherSpend: 0 });
    expect(alone[0]).not.toContain("W porównaniu");
    expect(alone[1]).not.toMatch(/poszło na kampanie|po tym samym czasie/);
    const week = (date: string) => ({ date, spend: 10, leads: 1 });
    expect((await page({ series: { unit: "week", points: ["2026-11-01", "2026-11-02", "2026-11-09"].map(week) } })).join("")).toContain("Pierwszy tydzień jest krótszy.");
    expect((await page({ series: { unit: "week", points: ["2026-11-01", "2026-11-08"].map(week) } })).join("")).not.toContain("Pierwszy tydzień jest krótszy.");
  });

  it("name the team's version in the document's title", async () => {
    // Texts of the document's own are UTF-16.
    const holds = async (data: ReportData) => (await renderReport(data, { thread })).includes(Buffer.from("zespół", "utf16le").swap16());
    expect(await holds(bare())).toBe(true);
    expect(await holds(forClient(bare()))).toBe(false);
  });

  it("carry one campaign or sixty, with the table's head on every page it takes", async () => {
    const one = await pagesOf(forClient(bare({ campaigns: campaigns(1) })));
    expect(one.length).toBe(3);
    const sixty = await pagesOf(forClient(bare({ campaigns: campaigns(60) })));
    const text = flat(sixty.join("\n"));
    // A name broken between two words has no space there.
    for (const c of campaigns(60)) expect(text.replaceAll(" ", "")).toContain(c.name.replaceAll(" ", ""));
    const withRows = sixty.filter((page) => /Leady \| Fotowoltaika/.test(page));
    expect(withRows.length).toBeGreaterThanOrEqual(3);
    for (const page of withRows) expect(page).toContain("Wydatki (PLN)");
    expect(flat((await pagesOf(forClient(bare({ campaigns: campaigns(120) })))).join("\n"))).toContain("i jeszcze 20");
  });

  it("say that there is nothing, or that it is not known, and never print an unknown figure as 0", async () => {
    const nothing = flat((await pagesOf(bare({ headline: headline(unknown), campaigns: [], summary: "", series: { unit: "day", points: [] } }))).join("\n"));
    expect(nothing.match(/—brak danych/g)).toHaveLength(11);
    expect(nothing).toContain("W tym okresie nie było kampanii z wydatkami.");
    expect(nothing).toContain("Brak danych za ten okres.");

    const [first] = campaigns(1);
    const blank = flat((await pagesOf(bare({ headline: headline(unknown), summary: "", series: { unit: "day", points: [{ date: "2026-11-01", spend: null, leads: null }] }, campaigns: [{ ...first, name: "Pusta", spend: null, leads: null, cpl: null, qualified: null, won: null, maxCpl: null, verdict: null }] }))).join("\n"));
    expect(blank).toContain("Pusta———————");
    const zero = flat((await pagesOf(bare({ headline: headline({ value: 0, previous: 0, change: 0 }), summary: "" })))[1]);
    expect(zero).toContain("0,00 złbez zmian");
    // Neither an arrow nor "0%" for one too small to be written.
    const tiny = flat((await pagesOf(bare({ headline: headline({ value: 1000, previous: 1000.2, change: -0.0002 }), summary: "" })))[1]);
    expect(tiny).toContain("1 000,00 złbez zmian");
    expect(tiny).not.toMatch(/[+\u2212]?0%(gorzej|lepiej|wcześniej)/);
    expect(flat((await pagesOf(bare({ headline: headline({ value: 1000, previous: 999, change: 0.001 }), summary: "" })))[1])).toContain("+0,1%");
  });

  it("warn in both templates, beside the figures, that some leads may be missing", async () => {
    for (const data of [reportSample({ leadsMissing: "now" }), forClient(reportSample({ leadsMissing: "now" }))]) {
      const pages = await pagesOf(data);
      expect(flat(pages[1])).toContain("Nie mamy pewności, że znamy wszystkie leady");
      expect(flat(pages.slice(2).join("\n")).match(/Leadów mogło być więcej/g)?.length).toBeGreaterThanOrEqual(2);
    }
    expect(flat((await pagesOf(reportSample())).join("\n"))).not.toMatch(/Nie mamy pewności|Leadów mogło być więcej/);
    // Only the period before: nothing is said against this one.
    const before = flat((await pagesOf(forClient(reportSample({ leadsMissing: "before" })))).join("\n"));
    expect(before).toContain("Nie znamy wszystkich leadów z poprzedniego okresu");
    expect(before).not.toMatch(/Nie mamy pewności|Leadów mogło być więcej/);
  });

  it("write amounts in the account's currency, huge ones shortened", async () => {
    const spend = async (currency: string, value: number) => flat((await pagesOf(bare({ account: { name: "K", currency }, headline: { ...headline(unknown), spend: { value, previous: null, change: null } } })))[1]);
    expect(await spend("JPY", 1234567)).toContain("1 234 567 JPY");
    expect(await spend("PLN", 9_999_999.99)).toContain("9 999 999,99 zł");
    expect(await spend("PLN", 1_234_567_890_123.45)).toContain("1,2 bln zł");
  });

  it("keep hostile names whole and readable, whatever else is wrong at the same time", async () => {
    const data = worstSample([plainPng()]);
    const pages = await pagesOf(data);
    expect(pages.length).toBeLessThanOrEqual(20);
    const text = flat(pages.join("\n"));
    expect(text).toContain("x".repeat(200));
    expect(text).toContain(data.account.name);
    for (const words of ["Zażółć gęślą jaźń ŻÓŁW", "🔥", "odwrócona nazwa z ukrytymi znakami", "Bez nazwy", "??????", "https://zla.example/obraz.png"]) expect(text).toContain(words);
    // Arabic and Hebrew are drawn from right to left.
    expect(text).toContain([..."קמפיין"].reverse().join(""));
    expect(text).not.toMatch(/[\u202a-\u202e\u0000]/);
  });
});

it.concurrent("says that Meta's results are of different kinds, in either template, at that split alone", async () => {
  const mixed = bare({ resultsMixed: ["age"], segments: { placement: [{ key: "facebook:feed", spend: 400, results: 20, costPerResult: 20, enough: true }], gender: [], age: [{ key: "25-34", spend: 500, results: null, costPerResult: null, enough: true }] } });
  for (const data of [mixed, forClient(mixed)]) {
    const text = flat((await pagesOf(data)).join("\n"));
    const [before, after, ...more] = text.split("Meta liczy tu jako wyniki różne rzeczy");
    expect([before.includes("Facebook"), after.includes("25"), after.includes("Facebook"), more]).toEqual([true, true, false, []]);
    expect(text).not.toContain("za mało danych");
  }
});

describe.concurrent("pictures", () => {
  const png = plainPng();
  const ad = { ...reportSample().bestAds[0] };

  it("are drawn when whole, and an empty tile stands in for anything else", async () => {
    const pictures = [png, png.subarray(0, 60), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), sampleWebp(), null];
    const pdf = await renderReport(bare({ bestAds: pictures.map((picture) => ({ ...ad, picture })) }), { thread });
    expect(flat(pdfPages(pdf).join("\n")).match(/Bez podglądu/g)).toHaveLength(4);
    expect(pdf.toString("latin1").match(/\/Subtype \/Image/g)).toHaveLength(1);
  });

  it("must have every row", () => {
    const interlaced = (bytes: number) => {
      const file = Buffer.from(plainPng(8, 8));
      file.set([8, 0, 0, 0, 1], 24);
      const data = deflateSync(Buffer.alloc(bytes));
      const size = Buffer.alloc(4);
      size.writeUInt32BE(data.length);
      return Buffer.concat([file.subarray(0, 33), size, Buffer.from("IDAT"), data, Buffer.alloc(4), Buffer.from("\0\0\0\0IEND\0\0\0\0")]);
    };
    expect(drawable(png)?.format).toBe("png");
    expect(drawable(sampleJpeg())?.format).toBe("jpg");
    // The seven passes of an 8 × 8 picture take 79 bytes with their filter marks.
    expect(drawable(interlaced(79))).not.toBeNull();
    expect(drawable(interlaced(78))).toBeNull();
    const short = Buffer.from(png);
    short.writeUInt32BE(41, 20);
    expect(drawable(short)).toBeNull();
    const vast = Buffer.from(png);
    vast.writeUInt32BE(60_000, 16);
    expect(drawable(vast)).toBeNull();
  });

  it("must have whole tables, which ffmpeg does not ask of a JPEG", () => {
    const jpeg = sampleJpeg();
    const table = (length: number, bytes: number) => Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xdb, 0, length]), Buffer.alloc(bytes), jpeg.subarray(2)]);
    expect(drawable(table(67, 65))?.format).toBe("jpg");
    expect(drawable(table(132, 130))?.format).toBe("jpg");
    const deep = table(131, 129);
    deep[6] = 0x10;
    expect(drawable(deep)).toBeNull();
    for (const length of [30, 66, 68, 100]) expect(drawable(table(length, length - 2)), String(length)).toBeNull();
  });

  it("never come from an address, not even one in a name", async () => {
    let asked = 0;
    // Of its own: other programs of the same machine may try any port.
    const path = `/${randomUUID()}.png`;
    const server = createServer((request, response) => {
      if (request.url === path) asked++;
      response.end();
    });
    await new Promise<void>((ready) => void server.listen(0, "127.0.0.1", ready));
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
    const picture = Buffer.from(address);
    await renderReport(bare({ account: { name: address, currency: "PLN" }, summary: `<img src="${address}">`, bestAds: [{ ...ad, name: address, campaign: address, picture }], brand: { logo: picture, color: null } }), { thread });
    server.close();
    expect(asked).toBe(0);
  });
});

describe.concurrent("limits", () => {
  it("refuse what is not a report, end one that takes too long, and one with too many pages", async () => {
    await expect(renderReport(bare({ account: { name: "K", currency: "złoty" } }), { thread })).rejects.toMatchObject({ code: "report_invalid" });
    await expect(renderReport(bare({ headline: headline({ value: NaN, previous: null, change: null }) }), { thread })).rejects.toMatchObject({ code: "report_invalid" });
    await expect(renderReport(reportSample(), { thread, timeoutMs: 1 })).rejects.toMatchObject({ code: "report_timeout" });
    const long = bare({ comment: Array(30).fill("słowo ".repeat(500)), campaigns: campaigns(60) });
    await expect(renderReport(long, { thread })).rejects.toMatchObject({ code: "report_too_long" });
  });
});

it("a colour that cannot be seen on white is not used for charts", () => {
  expect([null, "#1d4f91", "#ffe14d", "#ffffff"].map(markColor)).toEqual(["#00755a", "#1d4f91", "#494e52", "#494e52"]);
});
