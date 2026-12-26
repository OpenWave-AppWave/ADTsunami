import { describe, expect, it } from "vitest";
import { companyIn, leadSubjects } from "./people";

const about = (question: string, answer: string) => leadSubjects({ id: "1", name: null, email: null, phone: null, answers: [{ key: "k", question, answer }] }).slice(1);

describe("a lead's answers", () => {
  it("a plain yes or no is nobody's data, whatever stands around it", () => {
    for (const answer of ["tak", " Tak! ", "(nie)", "NIE MAM...", "-", "!!!", "", "nie podaję"]) expect([answer, about("Czy mamy Twój telefon i adres?", answer)]).toEqual([answer, []]);
    expect(about("Adres", "tak, Lipowa 7")).toEqual([{ id: "1", address: "tak, Lipowa 7" }]);
    expect(companyIn([{ key: "a", question: "Nazwa firmy", answer: "tak" }, { key: "b", question: "Nazwa firmy", answer: "Ogrody" }])).toBe("Ogrody");
  });

  it("takes a company only from a question that asks for its name", () => {
    const named = (question: string) => companyIn([{ key: "k", question, answer: "Ogrody Zawadzka" }]) !== null;
    for (const question of ["company name", "Company", "nazwa firmy", "Nazwa Twojej firmy", "nazwa dzialalnosci", "Firma:", "What is your company's name?"]) expect([question, named(question)]).toEqual([question, true]);
    for (const question of ["ile osob zatrudnia twoja firma", "Czym zajmuje się Twoja firma?", "company size", "business type", "Od kiedy prowadzisz działalność?"]) expect([question, named(question)]).toEqual([question, false]);
    expect(companyIn([{ key: "a", question: "ile osob zatrudnia twoja firma", answer: "1_5" }, { key: "b", question: "company name", answer: "Ogrody" }])).toBe("Ogrody");
  });

  it("takes no longer for an answer made to keep the server busy", () => {
    const started = performance.now();
    for (const hostile of ["!".repeat(60_000), `${"!".repeat(60_000)}ab`, `tak${"! ".repeat(30_000)}ab`, " ".repeat(60_000), "a!".repeat(30_000), "Aa ".repeat(20_000), "1.1.".repeat(15_000)])
      for (const question of ["Co dalej?", "Imię i telefon", "Data urodzenia", "Adres firmy"]) about(question, hostile);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
