import { describe, expect, it } from "vitest";
import { mask, type PiiValue, text } from "@/lib/ocean/pii";
import { written } from "./spoken";

const hmacKey = Buffer.from("a".repeat(32));
/** Tokens by value, so that two ways to say one number can be compared. */
const store = { issue: async (values: PiiValue[]) => new Map(values.map((v) => [v.hmac, `[${v.kind}_${v.hmac.slice(0, 6).toUpperCase()}]`])), reveal: async () => new Map(), linked: async () => new Set<string>() };
const masked = async (value: string) => (await mask({ t: text(written(value), [], Infinity) }, { store, hmacKey })) as { t: string };
const KIND = /\[([A-Z]+)_\w{6}\]/g;

describe("a number said aloud", () => {
  it.each([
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
    "They paid two hundred and fifty dollars in three parts",
    "Meet me at the office. Dot was there, at noon.",
    "kropka nad i, a małpa w zoo",
    "",
  ])("stays: %s", (said) => {
    expect(written(said)).toBe(said);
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
    ["a małpa wp kropka pl i b małpa wp kropka pl", "a@wp.pl i b@wp.pl"],
  ])("%s", async (said, address) => {
    expect(written(said)).toBe(address);
    expect((await masked(said)).t).not.toMatch(/@|małpa|gmail|wp/);
  });
});

it("takes a long hostile text in its stride", () => {
  for (const piece of ["dwa, ", "a kropka ", "małpa ", "sto kropka ", "dwa małpa wp kropka pl ", "12 ", "double ", "one hundred ", "sto dwadzieścia trzy yyy, "]) {
    const start = performance.now();
    written(piece.repeat(30_000));
    expect([piece, performance.now() - start < 2_000]).toEqual([piece, true]);
  }
});
