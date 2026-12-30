import { describe, expect, it } from "vitest";
import { peopleIn, withoutPeople } from "./hide";

const people = [{ id: "1", name: "Anna Kowalska", email: "anna.k@firma.example", phone: "+48 600 100 200" }, { id: "2", name: "Li Wrońska", email: null, phone: null }];

it("puts a plain word in the place of clients' data, in the member's language", async () => {
  const asked = "Czy Annie Kowalskiej, 600-100-200, anna.k@firma.example i p. Wrońskiej podoba się reklama? Kontakt: ktos@inny.example, 501 502 503, ul. Lipowa 7/2, PESEL 44051401359, konto 61 1090 1014 0000 0712 1981 2874.";
  const { texts: [question], hidden } = await withoutPeople([asked], people, "pl");
  expect(hidden).toBe(true);
  expect(question).toBe("Czy [usunięto: imię lub nazwisko], [usunięto: telefon], [usunięto: e-mail] i p. [usunięto: imię lub nazwisko] podoba się reklama? Kontakt: [usunięto: e-mail], [usunięto: telefon], [usunięto: adres], PESEL [usunięto: PESEL], konto [usunięto: numer konta].");
  expect((await withoutPeople(["Call Anna on 600100200"], people, "en")).texts[0]).toBe("Call [removed: name] on [removed: phone]");
});

it("leaves an ordinary question as it is", async () => {
  for (const question of ["Dlaczego koszt leada wzrósł z 23,50 do 41,20 zł od 2026-11-28?", "Która z 3 reklam jest najlepsza?\n- film\n- karuzela", "Czy 100 000 wyświetleń to dużo? <b>Tak</b>", "Czy 👨‍👩‍👧 na zdjęciu ❤️ działa?"]) expect(await withoutPeople([question], people, "pl")).toEqual({ texts: [question], hidden: false });
});

it("finds a name with letters nobody can see in it, and touches only the text that has one", async () => {
  const { texts, hidden } = await withoutPeople(["Czy Kow\u034fal\u2063sk\u{e0061}iej\u200b się podoba?", "Ładny ogród 👨‍👩‍👧"], people, "pl");
  expect(texts).toEqual(["Czy [usunięto: imię lub nazwisko] się podoba?", "Ładny ogród 👨‍👩‍👧"]);
  expect(hidden).toBe(true);
});

describe("whose names are looked for", () => {
  const answer = (value: string) => ({ key: "full_name", question: "Imię i nazwisko", answer: value });
  const person = (id: number, answers: string[]) => ({ id: `${id}`, name: null, email: `a${id}@k.example`, phone: `600${100_000 + id}`, answers: answers.map(answer) });

  it("are those of every lead, also when a form asked in its own words", async () => {
    const people = await peopleIn([{ ...person(1, []), name: "Anna Kowalska", answers: null }, person(2, ["Ewa Wrońska", "Jan Lis"])]);
    expect(people.map((one) => one.name ?? one.email)).toEqual(["Anna Kowalska", "a2@k.example", "Ewa Wrońska", "Jan Lis"]);
  });

  it("are bounded for forms full of them: the answers of the oldest go first, never a lead's own fields", async () => {
    const stuffed = Array.from({ length: 1_000 }, (_, i) => person(i, Array.from({ length: 22 }, (_, j) => `Ewa Nr${"abcdefghijklmnopqrstuvwxyz"[j]}`)));
    const old = { ...person(5_000, ["Ola Dawna"]), name: "Zofia Stara" };
    const people = await peopleIn([person(4_000, ["Jan Nowy"]), ...stuffed, old]);
    const answered = people.filter((one) => !one.email);
    expect(answered.length).toBeGreaterThan(9_000);
    expect(answered.length).toBeLessThan(10_100);
    expect(answered[0].name).toBe("Jan Nowy");
    expect(people.filter((one) => one.email && one.phone)).toHaveLength(1_002);
    expect(people.at(-1)).toMatchObject({ name: "Zofia Stara", email: old.email, phone: old.phone });
    const long = await peopleIn(Array.from({ length: 200 }, (_, i) => person(i, Array.from({ length: 50 }, () => "Ewa Maria Anna ".repeat(15)))));
    expect(long.reduce((sum, one) => sum + (one.name?.length ?? 0), 0)).toBeLessThan(205_000);
  });
});
