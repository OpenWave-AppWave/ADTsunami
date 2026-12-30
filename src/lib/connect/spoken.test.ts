import { describe, expect, it } from "vitest";
import { mask, type PiiValue, text } from "@/lib/ocean/pii";
import { knownOf, written, writtenAll } from "./spoken";

const hmacKey = Buffer.from("a".repeat(32));
/** Tokens by value, so that two ways to say one number can be compared. */
const store = { issue: async (values: PiiValue[]) => new Map(values.map((v) => [v.hmac, `[${v.kind}_${v.hmac.slice(0, 6).toUpperCase()}]`])), reveal: async () => new Map(), linked: async () => new Set<string>() };
const spoken = (value: string) => writtenAll([value])[0];
const masked = async (value: string, read = spoken) => (await mask({ t: text(read(value), [], Infinity) }, { store, hmacKey })) as { t: string };
const KIND = /\[([A-Z]+)_\w{6}\]/g;

// Hiding and leaving pull in opposite ways: every change of a pattern goes through both halves of this table.
describe("a stranger's number in a call", () => {
  it.each([
    ["mój numer to 601, 602, 603", "mój numer to [TELEFON]"],
    ["6 0 1 6 0 2 6 0 3", "[TELEFON]"],
    ["6, 0, 1, 6, 0, 2, 6, 0, 3", "[TELEFON]"],
    ["6,0,1,6,0,2,6,0,3", "[TELEFON]"],
    ["6-0-1-6-0-2-6-0-3", "[TELEFON]"],
    ["601,602,603", "[TELEFON]"],
    ["sześćset, sto, dwieście", "[TELEFON]"],
    ["601 - 602 - 603", "[TELEFON]"],
    ["60, 160, 26, 03", "[TELEFON]"],
    ["601, 60, 26, 03", "[TELEFON]"],
    ["48, 601, 602, 603", "[TELEFON]"],
    ["mój numer 60, 16, 02, 60, 3", "mój numer [TELEFON]"],
    ["tel. 601, 602, 603, 500 zł", "tel. [TELEFON], 500 zł"],
    ["512 340, 780", "[TELEFON]"],
    ["pięćset dwanaście trzysta czterdzieści, siedemset osiemdziesiąt", "[TELEFON]"],
    ["za dwa dni sześćset jeden sześćset dwa sześćset trzy", "za dwa dni [TELEFON]"],
    ["sześćset jeden sześćset dwa sześćset trzy dni robocze", "[TELEFON] dni robocze"],
    ["601 602, 603", "[TELEFON]"],
    ["601 602 603, 500 zł", "[TELEFON], 500 zł"],
    ["o 17:30, 601, 602, 603", "o 17:30, [TELEFON]"],
    ["my number is 601, 602, 603", "my number is [TELEFON]"],
    ["601\u2062602\u180e603", "[TELEFON]"],
    ["sześć\u200bset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "[TELEFON]"],
    ["PESEL 4 4 0 5 1 4 0 1 3 5 9", "PESEL [PESEL]"],
    ["PESEL 4405 1401 359", "PESEL [PESEL]"],
    ["PESEL 44 05 14 01 359", "PESEL [PESEL]"],
    ["PESEL 44, 05, 14, 01, 359", "PESEL [PESEL]"],
    ["Mój numer to sześćset dwa, sto dwadzieścia trzy, czterysta pięćdziesiąt sześć.", "Mój numer to [TELEFON]."],
    ["sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "[TELEFON]"],
    ["szescset dwa sto dwadziescia trzy czterysta piecdziesiat szesc", "[TELEFON]"],
    ["Sześć zero dwa jeden dwa trzy cztery pięć sześć", "[TELEFON]"],
    ["sześćset dwa, dwanaście, trzydzieści cztery, pięćdziesiąt sześć", "[TELEFON]"],
    ["Sześćset dwa. Sto dwadzieścia trzy. Czterysta pięćdziesiąt sześć. Dziękuję.", "[TELEFON]. Dziękuję."],
    ["602 sto dwadzieścia trzy 456", "[TELEFON]"],
    ["sześćset dwa, yyy, sto dwadzieścia trzy, no", "sześćset dwa, yyy, sto dwadzieścia trzy, no"],
    ["sześćset dwa, yyy, sto dwadzieścia trzy, eee, czterysta pięćdziesiąt sześć", "[TELEFON]"],
    ["czterdzieści osiem sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "[TELEFON]"],
    ["plus czterdzieści osiem, 602, 123, czterysta pięćdziesiąt sześć", "plus [TELEFON]"],
    ["sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć, dwa razy dzwonić", "[TELEFON], dwa razy dzwonić"],
    ["o 17:30 sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "o 17:30 [TELEFON]"],
    ["it is six oh two, one two three, four five six", "it is [TELEFON]"],
    ["six o two one twenty-three four hundred and fifty six", "[TELEFON]"],
    ["six hundred two, one hundred twenty three, four fifty six", "[TELEFON]"],
    ["double six two, one two three, four five six", "[TELEFON]"],
    ["PESEL czterdzieści cztery zero pięć czternaście zero jeden trzy pięć dziewięć", "PESEL [PESEL]"],
    ["PESEL czterdzieści cztery, zero pięć, czternaście, zero trzynaście, pięćdziesiąt dziewięć", "PESEL [PESEL]"],
  ])("%s", async (said, shown) => {
    expect((await masked(said)).t.replace(KIND, "[$1]")).toBe(shown);
  });

  it.each([
    ["tel. 601, 602, 603", "tel. [TELEFON]"],
    ["Jego tel 601, 602, 603", "Jego tel [TELEFON]"],
    ["Jego tel to 601, 602, 603", "Jego tel to [TELEFON]"],
    ["Jego nr tel: 601, 602, 603", "Jego nr tel: [TELEFON]"],
    ["Tel\n601, 602, 603", "Tel\n[TELEFON]"],
    ["Mój numer to: 601, 602, 603", "Mój numer to: [TELEFON]"],
    ["nr tel: 22, 123, 45, 67", "nr tel: [TELEFON]"],
    ["komórka 601,602,603, po 17", "komórka [TELEFON], po 17"],
    ["Zadzwoń pod 6, 0, 1, 6, 0, 2, 6, 0, 3", "Zadzwoń pod [TELEFON]"],
    ["call me at 601, 602, 603", "call me at [TELEFON]"],
    ["PESEL: 44, 05, 14, 01, 359", "PESEL: [PESEL]"],
    ["6 0 1 6 0 2 6 0 3", "[TELEFON]"],
    ["601 - 602 - 603", "[TELEFON]"],
    ["PESEL 4405 1401 359", "PESEL [PESEL]"],
    ["sześćset dwa, sto dwadzieścia trzy, czterysta pięćdziesiąt sześć", "[TELEFON]"],
  ])("is hidden in a written text too: %s", async (typed, shown) => {
    expect((await masked(typed, written)).t.replace(KIND, "[$1]")).toBe(shown);
  });

  it("gets the token of the written one", async () => {
    const token = (await masked("602 123 456")).t;
    expect(token).toMatch(/^\[TELEFON_/);
    for (const said of ["sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "czterdzieści osiem sześćset dwa sto dwadzieścia trzy czterysta pięćdziesiąt sześć", "six oh two one two three four five six"]) expect([said, (await masked(said)).t]).toEqual([said, token]);
    expect((await masked("jan kropka kowalski małpa wp kropka pl")).t).toBe((await masked("jan.kowalski@wp.pl")).t);
  });

  it.each([
    "To kosztuje pięćset dwa tysiące złotych",
    "Budżet: sto dwadzieścia trzy tysiące czterysta pięćdziesiąt sześć złotych",
    "Od trzystu, trzysta, czterysta, pięćset złotych",
    "trzysta czterysta pięćset euro",
    "dwudziestego drugiego grudnia o piętnastej trzydzieści",
    "o siedemnastej, dwa tysiące dwadzieścia sześć, pięć osób",
    "Mamy sto dwadzieścia trzy klientki i dwa sklepy",
    "jeden, dwa, trzy, próba mikrofonu",
    "czterdzieści cztery zero pięć czternaście zero jeden trzy pięć osiem",
    "3,5 procent od dwustu, w 2027 roku dwa razy",
    "trzysta, czterysta, pięćset",
    "sto dwadzieścia pięć, sto trzydzieści pięć, sto czterdzieści pięć metrów",
    "trzysta jeden, czterysta dwa, pięćset trzy sztuki",
    "three hundred, four hundred, five hundred units",
    "one hundred five, one hundred six, one hundred seven people",
    "500, 600, 700",
    "siedemset, sześćset, pięćset",
    "9 000, 12 000 albo 9 000, 15 000",
    "Ceny: 515, 625, 735",
    "Budget 515, 625, 735, 845",
    "515, 625, 735 zł",
    "515, 625, 735, 845 zł",
    "601, 625, 735 PLN, 12 leads",
    "Leady: 12, 15, 9, 20, 18",
    "CPL 312, 425, 515, 640",
    "7.30, 8.30, 9.30",
    "9.30, 10.30, 11.30",
    "o 7:30, 8:30, 9:30",
    "1,50, 2,50, 3,50",
    "30.12.2026, 5",
    "2026-12-30, 5",
    "2025, 2026, 5",
    "1 200 zł, 1 500 zł i 300",
    "100 x 200 x 300, 16:9, 4:5",
    "50%, 60%, 70%, 80%, 5",
    "$500, $600, $701",
    "od 100-200, potem 300",
    "120 m2, 3 pokoje, 2 osoby",
    "CPL stayed at 12.50 PLN and frequency is at 2.4.",
    "Cost per lead is at 61.20 PLN, target at 50.00.",
    "Call her back at 10.30, budget stays at 120.50 a day, site at garden.pl",
    "Interest at 7.5 percent",
    "Leads at 24.99 EUR each",
    "See the offer at example.com",
    "Frequency at one dot five",
    "44 05 14 01 358",
    "They paid two hundred and fifty dollars in three parts",
    "Meet me at the office. Dot was there, at noon.",
    "kropka nad i, a małpa w zoo",
    "",
    "Leady z ostatnich 7 dni: 5, 3, 12, 8, 10, 7, 4.",
    "Leads by day: 3, 5, 3, 8, 12, 4, 7, 6, 9, 11, 8, 5",
    "CPL dzień po dniu: 45, 52, 48, 61, 9",
    "Metraże: 45, 60, 72, 88, 5",
    "Wizyty o 5-7, 8-12, 14-16",
    "Free slots: 5, 7, 12, 14, 19, 8 May",
    "60, 16, 02, 60, 3",
    "601, 602, 603, 604",
    "one hundred twenty, one hundred ten, one hundred forty square feet",
    "twelve, fifteen, nine, twenty, eighteen feet",
  ])("stays, said or typed: %s", (said) => {
    expect([written(said), spoken(said)]).toEqual([said, said]);
  });

  it.each(["Kliknięcia: 531, 480, 612", "Zamówienie 501, 502, 503 gotowe", "Faktury 601, 602, 603", "Clicks: 531, 480, 612", "Oceny: 5, 3, 4, 5, 2, 5, 4, 4, 5"])("stays where it was typed: %s", (typed) => {
    expect(written(typed)).toBe(typed);
  });

  it("no list of results by day is taken for a phone in a written text", async () => {
    // The same lists at every run.
    let seed = 36;
    const random = (from: number, to: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return from + (Math.floor(seed / 65_536) % (to - from + 1));
    };
    for (const [length, from, to] of [[7, 1, 20], [14, 1, 20], [30, 1, 20], [7, 300, 900]]) {
      const lists = Array.from({ length: 1_000 }, () => Array.from({ length }, () => random(from, to)).join(", "));
      expect(lists.filter((list) => written(`Leady: ${list}.`) !== `Leady: ${list}.`)).toEqual([]);
    }
  });
});

describe("an email said aloud", () => {
  it.each([
    ["mój mail to jan kropka kowalski małpa gmail kropka com, dziękuję", "mój mail to jan.kowalski@gmail.com, dziękuję"],
    ["Małgosia podkreślnik łoś małpa poczta kropka onet kropka pl", "malgosia_los@poczta.onet.pl"],
    ["biuro małpa wp pl", "biuro@wp.pl"],
    ["biuro małpa firma.pl", "biuro@firma.pl"],
    ["jan osiemdziesiąt pięć małpa wp kropka pl", "jan85@wp.pl"],
    ["jan85 małpa wp kropka pl", "jan85@wp.pl"],
    ["john dot smith at gmail dot com", "john.smith@gmail.com"],
    ["biuro małpa moja myślnik firma kropka pl", "biuro@moja-firma.pl"],
    ["j a n małpa wp kropka pl", "jan@wp.pl"],
    ["adres to jan kowal małpa wp kropka pl", "adres to jankowal@wp.pl"],
    ["john at gmail.com", "john@gmail.com"],
    ["john at firm com", "john@firm.com"],
    ["a małpa wp kropka pl i b małpa wp kropka pl", "a@wp.pl i b@wp.pl"],
  ])("%s", async (said, address) => {
    expect(written(said)).toBe(address);
    expect((await masked(said)).t).not.toMatch(/@|małpa|gmail|wp/);
  });
});

describe("what we know of a lead", () => {
  const known = knownOf([{ phone: "+48 600 100 200", email: "lucja@klient.example", address: "ul. Lipowa 7, Gdańsk" }]);
  it.each([
    ["sześćset sto dwieście sześćset sto dwieście", "600 100 200 600 100 200"],
    ["jeden sześćset sto dwieście", "jeden 600 100 200"],
    ["sześćset, potem sto dwieście", "600 100 200"],
    ["sześćset sto dwieście złotych", "600 100 200 złotych"],
    ["600 i 100 i 200", "600 100 200"],
    ["six hundred and then one hundred, two hundred", "600 100 200"],
    ["6, 0, 0, 1, 0, 0, 2, 0, 0, 5", "600 100 200, 5"],
    ["ulica Lipowa siedem", "ulica Lipowa 7"],
    ["na Lipowej siedem", "na Lipowej 7"],
    ["Lipowa numer 7", "Lipowa 7"],
    ["przy Lipowej, numer siedem", "przy Lipowej 7"],
    ["Lipowa osiem, lipa siedem", "Lipowa osiem, lipa siedem"],
    ["pisać lucja małpa klient kropka example", "pisać lucja@klient.example"],
    ["sześćset złotych i sto dwieście", "sześćset złotych i sto dwieście"],
  ])("%s", (said, shown) => {
    expect(written(said, known)).toBe(shown);
  });
});

it("a number begun in one text ends in it, and nobody's words are taken for a pause", () => {
  expect(writtenAll(["mój numer to 601 602", "603 dziękuję"])).toEqual(["mój numer to 601 602 603", " dziękuję"]);
  expect(writtenAll(["sześćset dwa sto", "", "dwadzieścia trzy czterysta pięćdziesiąt sześć"])).toEqual(["602 123 456", "", ""]);
  const apart = ["mój numer to 601 602", "tak, słucham", "603"];
  expect(writtenAll(apart)).toEqual(apart);
  const offers = ["Dam trzysta", "pięćset", "czterysta i umowa"];
  expect(writtenAll(offers)).toEqual(offers);
  expect(writtenAll(["5", "601, 602, 603"])).toEqual(["5", "601 602 603"]);
  expect(writtenAll(["sześćset", "sto", "dwieście"], knownOf([{ phone: "600 100 200" }]))).toEqual(["600 100 200", "", ""]);
  expect(writtenAll(["a\ue000b", "c"])).toEqual(["ab", "c"]);
  expect(writtenAll([])).toEqual([]);
});

it("takes a long hostile text in its stride", () => {
  for (const piece of ["dwa, ", "a kropka ", "małpa ", "sto kropka ", "dwa małpa wp kropka pl ", "12 ", "double ", "one hundred ", "sto dwadzieścia trzy yyy, ", "1,", "1.1.", "6 i ", "600 100 ", "lipowa numer ", "j ", "jan ", "1", "sto, "]) {
    const start = performance.now();
    writtenAll([piece.repeat(150_000 / piece.length)], knownOf([{ phone: "600 100 200", address: "Lipowa 7" }]));
    expect([piece, performance.now() - start < 2_000]).toEqual([piece, true]);
  }
}, 20_000);
