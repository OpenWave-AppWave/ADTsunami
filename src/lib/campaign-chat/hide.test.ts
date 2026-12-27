import { expect, it } from "vitest";
import { withoutPeople } from "./hide";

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
