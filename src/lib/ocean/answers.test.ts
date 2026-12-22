import { describe, expect, it } from "vitest";
import { answerSubjects, idsIn, kindsOf } from "./answers";
import { mask, type PiiStore, type PiiValue, text } from "./pii";

const hmacKey = Buffer.alloc(32, 7);
const store: PiiStore = { issue: async (values: PiiValue[]) => new Map(values.map((v) => [v.hmac, `[${v.kind}_000000]`])), reveal: async () => new Map(), linked: async () => new Set() };
/** A note about a person who gave one answer, as an AI client sees it. */
const note = async (question: string, answer: string, written: string) => String(await mask(text(written, answerSubjects("1", [{ question, answer }], true)), { store, hmacKey })).replaceAll("_000000", "");

describe("an answer", () => {
  it("is personal by its question, or by its look when the question says nothing", () => {
    const kinds = (question: string, answer: string) => kindsOf({ question, answer });
    expect(kinds("Imię i numer telefonu", "Jan, 600 100 200")).toEqual(["OSOBA", "TELEFON"]);
    expect(kinds("Kto to będzie?", "J. Kowalska")).toEqual(["OSOBA"]);
    expect(kinds("Kto to będzie?", "J.Kowalska")).toEqual(["OSOBA"]);
    expect(kinds("Gdzie?", "Lipowa 7, Gdańsk")).toEqual(["ADRES"]);
    for (const plain of ["ogród i taras", "do 5000 zł", "30-100 osób", "Tak", "Wtorek. może środa"]) expect([plain, kinds("Co dalej?", plain)]).toEqual([plain, []]);
  });

  it("takes no longer for an answer made to keep the server busy", () => {
    const started = performance.now();
    for (const hostile of ["!".repeat(60_000), `${"!".repeat(60_000)}ab`, `tak${"! ".repeat(30_000)}ab`, " ".repeat(60_000), "a!".repeat(30_000), "Aa ".repeat(20_000), "1.1.".repeat(15_000)])
      for (const question of ["Co dalej?", "Imię i telefon", "Data urodzenia", "Adres firmy"]) answerSubjects("1", [{ question, answer: hostile }], false);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(["tak", " Tak! ", "(nie)", "NIE MAM...", "-", "!!!", ""].map((answer) => kindsOf({ question: "Telefon", answer }))).toEqual(Array(7).fill([]));
  });

  it("hides a birth date in every common spelling", async () => {
    for (const given of ["1980-02-03", "3.02.1980", "03/02/1980"])
      for (const written of ["3 lutego 1980", "03 luty 1980 r.", "3 lut 1980", "February 3, 1980", "3 Feb 1980", "3.2.1980", "1980-02-03"]) expect([given, written, await note("Data urodzenia", given, `Ur. ${written}, dzwonić rano`)]).toEqual([given, written, expect.stringMatching(/^Ur\. \[ID\](?: r\.)?, dzwonić rano$/)]);
    expect(await note("Data urodzenia", "1980-02-03", "Spotkanie 3 marca 1980")).toBe("Spotkanie 3 marca 1980");
  });

  it("hides a tax number with or without its country", async () => {
    expect(await note("NIP", "PL5213456785", "Faktura na 521-345-67-85.")).toBe("Faktura na [ID].");
    expect(await note("NIP", "521 345 67 85", "Faktura na PL5213456785.")).toBe("Faktura na [ID].");
    expect(idsIn("nie mam")).toEqual(["nie mam"]);
  });

  it("hides every street of an address, and an English one with a short word", async () => {
    expect(await note("Adres", "Gdańsk 80-180, Lipowa 7", "Dom na Lipowej 7, wjazd od Lipowej 12")).toBe("Dom na [ADRES], wjazd od Lipowej 12");
    expect(await note("Address", "12 St John's Road, London", "Meet at 12 St John today, 12 st floor")).toBe("Meet at [ADRES] today, 12 st floor");
  });
});
