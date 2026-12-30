import { describe, expect, it } from "vitest";
import fixture from "./fixtures/pii.json";
import { company, findTokens, isLegalEntity, mask, newToken, pii, piiHmac, type PiiStore, type PiiValue, safe, type Subject, text, unmask, unmaskFor, TooManyValues } from "./pii";

const hmacKey = Buffer.alloc(32, 7);
function memoryStore() {
  const byHmac = new Map<string, string>();
  const values = new Map<string, string>();
  const calls: PiiValue[][] = [];
  const store: PiiStore = {
    issue: async (list) => {
      calls.push(list);
      for (const v of list) {
        if (byHmac.has(v.hmac)) continue;
        const token = newToken(v.kind);
        byHmac.set(v.hmac, token);
        values.set(token, v.value);
      }
      return new Map(list.map((v) => [v.hmac, byHmac.get(v.hmac)!]));
    },
    reveal: async (tokens) => new Map(tokens.flatMap((t) => (values.has(t) ? [[t, values.get(t)!]] : []))),
    linked: async () => new Set(),
  };
  return { store, calls, values };
}
const kindsOnly = (value: unknown) => String(value).replace(/\[([A-Z]+)_[0-9A-Z]{6}\]/g, "[$1]");
const subject: Subject = fixture.subject;

/**
 * How many times longer `run` takes for the whole input than for an eighth of it 8 times over: about 1 when the time grows
 * with the length, 8 when it grows with its square. Both sides work about as long, so what else the machine does hits them
 * alike; each counts by the fastest of 5 tries, or of up to 15 while it looks like a square.
 * No new try after 3 seconds: runs that long are not at the mercy of an interruption.
 */
async function growth(run: (share: number) => Promise<unknown>) {
  const fastest = { parts: Infinity, whole: Infinity };
  const begun = performance.now();
  for (let i = 0; i < 2 || (performance.now() - begun < 3_000 && (i < 5 || (i < 15 && fastest.whole / fastest.parts >= SQUARE))); i++) {
    const started = performance.now();
    for (let part = 0; part < 8; part++) await run(1 / 8);
    const between = performance.now();
    await run(1);
    fastest.parts = Math.min(fastest.parts, between - started);
    fastest.whole = Math.min(fastest.whole, performance.now() - between);
  }
  return fastest.whole / fastest.parts;
}
const SQUARE = 4;

describe("masking text", () => {
  it.each(fixture.masked)("%s", async (_name, input, expected) => {
    expect(kindsOnly(await mask(text(input, subject), { store: memoryStore().store, hmacKey }))).toBe(expected);
  });

  it.each(fixture.untouched)("leaves %s", async (_name, input) => {
    expect(await mask(text(input, subject), { store: memoryStore().store, hmacKey })).toBe(input);
  });

  it("finds the usual case forms of Polish names", async () => {
    const forms: [string, string[]][] = [
      ["Monika Nowak", ["Moniki", "Monice", "Monikę", "Moniką", "Moniko", "Nowakowi", "Nowakiem", "Nowakowie"]],
      ["Marek Wójcik", ["Marka", "Markowi", "Markiem", "Marku", "Wójcika", "Wójcikiem", "WÓJCIK"]],
      ["Kinga Żak-Bąk", ["Kindze", "Kingę", "Żaka", "Bąkiem"]],
      ["Robert Zieliński", ["Robercie", "Zielińskiego", "Zielińskiemu", "Zielińscy", "Zielińskimi"]],
      ["Jan Stępień", ["Stępnia", "Stępniem", "Stępniowi"]],
      ["Anna Kwiecień", ["Kwietnia", "Kwietniem"]],
      ["Adam Marzec", ["Marca", "Marcem"]],
      ["Ewa Kupiec", ["Kupca", "Kupcem"]],
      ["Adam Kozioł", ["Kozła", "Kozłem", "Kozłowi"]],
      ["Ewa Gołąb", ["Gołębia", "Gołębiem"]],
      ["Jan Styczeń", ["Stycznia"]],
      ["Jan Grudzień", ["Grudnia"]],
      ["Jan Bąk", ["Bąkowie"]],
      ["Jan Mały", ["Małym", "Małych"]],
      ["Adam Kozieł", ["Kozła"]],
      ["Adam Orzeł", ["Orła", "Orłem"]],
      ["Krzysiek Wilk", ["Krzyśkiem", "Krzyśka"]],
      ["Maciek Wilk", ["Maćka", "Maćkowi"]],
      ["Jan Ryś", ["Rysia", "Rysiem", "Rysiowi"]],
      ["Maja Lis", ["Mai", "Maję", "Lisa"]],
      ["Jan Mróz", ["Jana", "Janowi", "Janem", "Janie", "Mrozem", "Mrozowi"]],
    ];
    const missed: string[] = [];
    for (const [name, list] of forms) for (const form of list) if (kindsOnly(await mask(text(`x ${form} y`, { id: "1", name }), { store: memoryStore().store, hmacKey })) !== "x [OSOBA] y") missed.push(form);
    expect(missed).toEqual([]);
  });

  it("knows the person's own phone in any spelling", async () => {
    for (const stored of ["+48600100200", "600 100 200", "0048 600-100-200"]) {
      for (const written of ["600100200", "tel:600100200", "600/100/200", "6 0 0 1 0 0 2 0 0", "(+48) 600 100 200", "48600100200", "600\u00a0100\u00a0200", "600\u200b100200", "\u202a600\u200d100\u200c200\u202c", "\u2066600 100\u200e 200\u2069"]) {
        const out = await mask(text(`x ${written} y`, { id: "1", phone: stored }), { store: memoryStore().store, hmacKey });
        expect([stored, written, /\d/.test(String(out).replace(/\[TELEFON_\w{6}\]/g, ""))]).toEqual([stored, written, false]);
      }
    }
  });

  it("knows short names and a foreign number written the local way", async () => {
    const about = (written: string, extra: Partial<Subject>) => mask(text(written, { id: "1", ...extra }), { store: memoryStore().store, hmacKey }).then(kindsOnly);
    expect(await about("Jan Li dzwonił, li tylko", { name: "Jan Li" })).toBe("[OSOBA] [OSOBA] dzwonił, li tylko");
    expect(await about("tel. 067 123 45 67 lub 380 67 1234567", { phone: "+380 67 123 45 67" })).toBe("tel. [TELEFON] lub [TELEFON]");
    expect(await about("Dowód abc 123456, ur. 1980-02-03, 1980", { ids: ["ABC123456", "1980-02-03", "nie"] })).toBe("Dowód [ID], ur. [ID], 1980");
    expect(await about("na Jana Pawła II 12", { address: "Jana Pawła II 12/4, Gdańsk" })).toBe("na Jana [ADRES]");
    for (const address of ["Lipowa 7 m. 3, Gdańsk", "Lipowa 7 w Gdańsku", "Lipowa 7 - Gdańsk", "ul.Lipowa 7a"]) expect([address, await about("spotkanie na Lipowej 7", { address })]).toEqual([address, "spotkanie na [ADRES]"]);
    expect(await about("visit at 12 Oak Street", { address: "12 Oak Street, London" })).toBe("visit at [ADRES]");
  });

  it("does not take a month for Jan", async () => {
    expect(await mask(text("January report", { id: "1", name: "Jan Li" }), { store: memoryStore().store, hmacKey })).toBe("January report");
  });

  it.each([
    ["EMAIL", "jan.kowalski@gmail.example"],
    ["TELEFON", "+48 600 100 200"],
    ["PESEL", "44051401359"],
    ["IBAN", "PL61 1090 1014 0000 0712 1981 2874"],
    ["OSOBA", "Łukasz Kowalski"],
    ["ADRES", "ul. Długa 5/7, Poznań"],
  ])("never lets the length limit show a part of %s", async (kind, value) => {
    const { store } = memoryStore();
    for (let shown = 0; shown <= value.length + 1; shown += 1) {
      const out = await mask(text(`tel. ${value} koniec`, subject, 5 + shown), { store, hmacKey });
      expect(kindsOnly(out)).toBe(shown === 0 ? "tel. " : shown <= value.length ? `tel. [${kind}]` : `tel. [${kind}] `);
    }
    // An unmarked string has its own limit.
    if (kind === "OSOBA" || kind === "ADRES") return;
    const unmarked = `${"x ".repeat(9_998)}${value} koniec`;
    expect(kindsOnly(await mask(unmarked, { store, hmacKey }))).toBe(`${"x ".repeat(9_998)}[${kind}]`);
  });

  it("knows an email its sender cut off", async () => {
    expect(kindsOnly(await mask("Pisz: jan.kowalski@gm", { store: memoryStore().store, hmacKey }))).toBe("Pisz: [EMAIL]");
    expect(kindsOnly(await mask("Pisz: jan.kowalski@", { store: memoryStore().store, hmacKey }))).toBe("Pisz: [EMAIL]");
  });

  it("stays fast for many people and a text with Polish letters", async () => {
    const people = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: `Łucja Nowak${"abcdefghijklmnoprstu"[i]}`, phone: `+48 60${i % 10} 1${i + 10} 2${i + 10}` }));
    const deps = { store: memoryStore().store, hmacKey };
    const masked = String(await mask(text(`Zażółć ą, tel. ${people[7].phone}`, people), deps));
    expect(kindsOnly(masked)).toBe("Zażółć ą, tel. [TELEFON]");
    expect(await unmaskFor(masked, people, deps.store)).toMatchObject({ ok: true });
    expect(await growth((share) => mask(text("Zażółć ą, tel. +48 607 117 217 ".repeat(120 * share), people), deps))).toBeLessThan(SQUARE);
  }, 30_000);

  it("finds the case forms of short names in another alphabet", async () => {
    for (const [name, forms] of [["Иван Петров", ["Иван Петров", "Ивану Петрову", "Ивана", "Иваном"]], ["Олег", ["Олега", "Олегу"]], ["Анна Ли", ["Анной", "Анне", "Анны"]]] as const)
      for (const form of forms) expect([form, kindsOnly(await mask(text(`Встреча: ${form}, завтра`, { id: "1", name }), { store: memoryStore().store, hmacKey }))]).toEqual([form, "Встреча: [OSOBA], завтра"]);
  });

  it("stays fast on long names in another alphabet, each written by a stranger", async () => {
    const word = (n: number) => [...n.toString(8).padStart(5, "0")].map((d) => "бвгджзкл"[Number(d)]).join("");
    const people = Array.from({ length: 40 }, (_, p) => ({ id: `${p}`, name: Array.from({ length: 16 }, (_, i) => word(p * 16 + i + 1)).join(" ") }));
    const hide = (some: typeof people) => mask(text(some.map((p) => p.name).join(", "), some, 10_000), { store: memoryStore().store, hmacKey });
    expect(String(await hide(people))).not.toMatch(/[а-я]/);
    // A pattern with `\p{L}` for each person read the whole text for each.
    expect(await growth((share) => hide(people.slice(0, 40 * share)))).toBeLessThan(SQUARE);
  }, 30_000);

  it("stays fast on texts full of addresses about hundreds of people", async () => {
    const people = Array.from({ length: 600 }, (_, i) => ({ id: `${i}`, name: `Osoba${i} Nazwisko${i}`, email: `osoba${i}@klient.example`, phone: `+48 ${600_000_000 + i * 7919}` }));
    const addresses = (from: number, length: number) => Array.from({ length: length / 4 }, (_, i) => `a${from + i}@`).join(" ").slice(0, length);
    const { store, calls } = memoryStore();
    const ten = Array.from({ length: 10 }, (_, i) => text(addresses(i * 1000, 4_000), people));
    await expect(mask(ten, { store, hmacKey })).rejects.toThrow(TooManyValues);
    // The search ends at the same number of values in any text, so growth would say little here. Some 80 ms about 5 people; a square takes 4 s.
    const refusedIn = async () => {
      const started = performance.now();
      await expect(mask(text(addresses(0, 120_000), people.slice(0, 5), 120_000), { store, hmacKey })).rejects.toThrow(TooManyValues);
      return performance.now() - started;
    };
    expect(Math.min(await refusedIn(), await refusedIn())).toBeLessThan(2_000);
    // Nothing is stored for an answer that is refused.
    expect(calls).toEqual([]);
    const masked = await mask(text("Drugi kontakt: ktos@inny.example", people), { store, hmacKey });
    expect(kindsOnly(masked)).toBe("Drugi kontakt: [EMAIL]");
    expect(calls[0].map((v) => v.subject)).toEqual(people.slice(0, 30).map((p) => p.id));
  }, 30_000);

  it.each([
    ["DE89370400440532013000", "[IBAN]"],
    ["GB82 WEST 1234 5698 7654 32 i dalej", "[IBAN] i dalej"],
    ["no93-8601-1117-947", "[IBAN]"],
    ["PL61109010140000071219812874rachunek", "[IBAN]rachunek"],
    ["PL61109010140000071219812874 DE89370400440532013000", "[IBAN] [IBAN]"],
    ["UM12 GB82WEST12345698765432", "UM12 [IBAN]"],
    ["PL62109010140000071219812874", "PL62109010140000071219812874"],
  ])("finds the whole account number and nothing behind it: %s", async (written, shown) => {
    expect(kindsOnly(await mask(written, { store: memoryStore().store, hmacKey }))).toBe(shown);
  });

  it("reads a text full of beginnings of account numbers about as fast as words", async () => {
    const time = async (part: string) => {
      const input = text(part.repeat(8_000), null, 40_000);
      let best = Infinity;
      for (let i = 0; i < 3; i += 1) {
        const from = performance.now();
        await mask(input, { store: memoryStore().store, hmacKey });
        best = Math.min(best, performance.now() - from);
      }
      return best;
    };
    // Some 2 times as long; counted anew for every length it was over 100 times.
    expect((await time("PL61 ")) / (await time("abcd "))).toBeLessThan(20);
  });

  it("stays fast on hostile text", async () => {
    const grows = async (hide: (share: number) => unknown) => growth((share) => mask(hide(share), { store: memoryStore().store, hmacKey }));
    const marks = (share: number) => "a" + "\u0301\u0316".repeat(100_000 * share);
    expect(await grows((share) => ({ a: marks(share), b: text(marks(share), { id: "1", name: marks(share), email: marks(share) }, 200_000) }))).toBeLessThan(SQUARE);
    for (const [part, times] of [["a", 20_000], ["1 ", 10_000], ["a.", 10_000], ["@a.", 6_000], ["PL00 ", 4_000], ["Kowalsk ", 2_500], ["+4", 10_000], ["kowalski", 2_500], ["ul. a ", 3_300], ["a1 ", 6_600], ["12-345 ", 2_800], ["12 ", 6_600], ["x.com/a ", 240], ["facebook.com/", 1_500], ["12-345 a", 240], [`${"a".repeat(40)} `, 480]] as const) {
      const input = (share: number) => (part === "a1 " ? "ul. " : "") + part.repeat(times * share);
      expect([part, await grows((share) => ({ a: input(share), b: text(input(share), subject, 20_000) }))]).toEqual([part, expect.toSatisfy((times: number) => times < SQUARE)]);
    }
    // What a form's answer may put into the lead itself.
    for (const [part, times] of [["a", 2_000], ["a ", 1_000], ["1 ", 1_000], ["a1 ", 660], ["kowalski ", 220]] as const) {
      const value = (share: number) => part.repeat(times * share);
      const about = (written: string): Subject => ({ id: "1", name: written, email: written, phone: written, address: written, company: written, ids: [written] });
      expect([part, await grows((share) => text(`${"a".repeat(2_000 * share)} ${value(share)} 5`, about(value(share))))]).toEqual([part, expect.toSatisfy((times: number) => times < SQUARE)]);
    }
  }, 60_000);
});

describe("the gaps found in review", () => {
  const show = async (written: string, about: Parameters<typeof text>[1] = null) => kindsOnly(await mask(text(written, about), { store: memoryStore().store, hmacKey }));

  it.each(fixture.towns)("a postal code hides %s, written big or small", async (town) => {
    for (const written of [town, town.toLowerCase()]) expect([written, await show(`Adres ${written}, dojazd tak`)]).toEqual([written, "Adres [ADRES], dojazd tak"]);
  });

  it("a range of people, money or things is no address", async () => {
    for (const plain of ["30-100 osób", "10-500 zł", "10-500 złotych", "20-150 pracowników", "10-100 os.", "10-200 pln", "15-100 m2", "10-120 dni", "10-200 leadów", "10-200 kampanii", "20-100 people"]) expect(await show(plain)).toBe(plain);
  });

  it("a link to a profile is a person", async () => {
    expect(await show("Profil: https://www.linkedin.com/in/jkowal-88a, FB facebook.com/jkowal.")).toBe("Profil: [ID], FB [ID].");
    for (const plain of ["https://www.linkedin.com/company/ocean", "strona ogrody.example/oferta", "netflix.com/title"]) expect(await show(plain)).toBe(plain);
  });

  it("knows Lew and Gwiazda in other cases", async () => {
    expect(await show("Rozmowa z Lwem i o Lwie", { id: "1", name: "Lew Starowicz" })).toBe("Rozmowa z [OSOBA] i o [OSOBA]");
    expect(await show("Dałem Gwieździe znać", { id: "1", name: "Ewa Gwiazda" })).toBe("Dałem [OSOBA] znać");
  });

  it("stays fast on a text full of a name a hundred people share", async () => {
    const people = Array.from({ length: 100 }, (_, i) => ({ id: `${i}`, name: `Anna Nazwisko${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}` }));
    const deps = { store: memoryStore().store, hmacKey };
    const hide = (share: number) => mask(text("Anna ".repeat(4_000 * share), people, 20_000), deps);
    expect(kindsOnly(await hide(1)).startsWith("[OSOBA]")).toBe(true);
    expect(await growth(hide)).toBeLessThan(SQUARE);
  }, 30_000);

  it("a first name two people share is neither of them, and goes when either is erased", async () => {
    const people = [{ id: "a", name: "Anna Nowak" }, { id: "b", name: "Anna Kowalska" }];
    const { store, calls } = memoryStore();
    const [both, full, one] = (await mask([text("Anna dzwoniła", people), text("Anna Nowak dzwoniła", people), pii("OSOBA", "Anna Nowak", "a")], { store, hmacKey })) as string[];
    expect(full).toBe(`${one} dzwoniła`);
    expect(both).toMatch(/^\[OSOBA_\w+\] dzwoniła$/);
    expect(both).not.toBe(full);
    expect(calls[0].filter((v) => v.value === "Anna").map((v) => v.subject)).toEqual(["a", "b"]);
    // The same person twice, or one Anna alone, is no question.
    expect(await mask(text("Anna dzwoniła", [people[0], { id: "x", name: "Anna Nowak" }]), { store, hmacKey })).toBe(full);
  });
});

describe("masking a result", () => {
  const tree = {
    id: safe("lead-1"),
    name: pii("OSOBA", subject.name, subject.id),
    email: pii("EMAIL", subject.email, subject.id),
    none: pii("EMAIL", null, subject.id),
    missing: undefined,
    forgotten: `kontakt ${subject.email}`,
    [`klucz ${subject.phone}`]: 1,
    notes: [text(`Łukasz: ${subject.phone}, ${subject.address}`, subject), new Date("2026-12-22T00:00:00Z"), 12.5, true, null],
  };

  it("leaves no value of the person anywhere in the serialised answer", async () => {
    const out = JSON.stringify(await mask(tree, { store: memoryStore().store, hmacKey }));
    for (const value of [subject.name, subject.email, subject.phone, subject.address, "Łukasz", "Kowalsk", "600 100 200"]) expect(out).not.toContain(value);
    expect(JSON.parse(out)).toMatchObject({ id: "lead-1", none: null });
    expect(out).not.toContain("missing");
  });

  it("gives one value one token, whatever its spelling, in one call to the store", async () => {
    const { store, calls } = memoryStore();
    const [a, b, c, d] = (await mask([pii("EMAIL", "Jan@X.example", "1"), pii("EMAIL", "jan@x.example", "2"), pii("TELEFON", "+48 600 100 200", "1"), text("tel. 600-100-200")], { store, hmacKey })) as string[];
    expect(a).toBe(b);
    expect(d).toBe(`tel. ${c}`);
    expect(calls).toHaveLength(1);
    // Both people are linked to the shared address, so erasing either removes the token.
    expect(calls[0].filter((v) => v.kind === "EMAIL").map((v) => v.subject)).toEqual(["1", "2"]);
  });

  it("a phone written with more words is that phone's token, and stands for the number alone", async () => {
    const { store, calls } = memoryStore();
    const [a, b] = (await mask([pii("TELEFON", "600 100 200, po 17, pytać o Annę", "1"), pii("TELEFON", "+48 600 100 200", "2")], { store, hmacKey })) as string[];
    // One person's words are never shown in place of another's phone.
    expect(a).toBe(b);
    expect(calls[0].map((v) => v.value)).toEqual(["600 100 200", "+48 600 100 200"]);
    expect(piiHmac(hmacKey, "TELEFON", "600 100 200, po 17, pytać o Annę")).toBe(piiHmac(hmacKey, "TELEFON", "600100200"));
  });

  it("keeps apart people who wrote no number as their phone", async () => {
    const [a, b, c] = (await mask([pii("TELEFON", "Anna", "1"), pii("TELEFON", "nie podaję", "2"), pii("TELEFON", "Nie  podaję", "3")], { store: memoryStore().store, hmacKey })) as string[];
    expect(a).not.toBe(b);
    expect(b).toBe(c);
  });

  it("fails rather than show a value whose token is missing", async () => {
    const store: PiiStore = { issue: async () => new Map(), reveal: async () => new Map(), linked: async () => new Set() };
    await expect(mask(pii("EMAIL", "a@b.example", null), { store, hmacKey })).rejects.toThrow("a value has no token");
  });

  it("depends on the key", () => {
    expect(piiHmac(hmacKey, "EMAIL", "a@b.example")).not.toBe(piiHmac(Buffer.alloc(32, 8), "EMAIL", "a@b.example"));
  });
});

describe("a text about several people", () => {
  const anna = { id: "a", name: "Anna Nowak", email: "anna@klient.example" };
  const other = { id: "b", name: "Anna Kowalska", phone: "+48 600 100 200" };

  it("hides each of them under their own token, linked to the right person", async () => {
    const { store, calls } = memoryStore();
    const [note, first, second] = (await mask([text("Anna Kowalska i Nowak, 600100200, obcy@klient.example", [anna, other]), pii("OSOBA", anna.name, "a"), pii("OSOBA", other.name, "b")], { store, hmacKey })) as string[];
    expect(note).toMatch(/^\[OSOBA_\w+\] i \[OSOBA_\w+\], \[TELEFON_\w+\], \[EMAIL_\w+\]$/);
    expect(note.startsWith(`${second} i ${first}, `)).toBe(true);
    const owners = (kind: string) => calls[0].filter((v) => v.kind === kind).map((v) => v.subject).sort();
    // A stranger's email goes when either of them is erased.
    expect(owners("EMAIL")).toEqual(["a", "b"]);
    expect(kindsOnly(await mask(text("Anna Kowalska i Nowak", anna), { store, hmacKey }))).toBe("[OSOBA] Kowalska i [OSOBA]");
  });

  it("lets a proposal name any of them and no one else", async () => {
    const { store } = memoryStore();
    const [a, b, c] = (await mask([pii("OSOBA", anna.name, "a"), pii("OSOBA", other.name, "b"), pii("OSOBA", "Celina Wrońska", "c")], { store, hmacKey })) as string[];
    expect(await unmaskFor(`${a} i ${b}`, [anna, other], store)).toEqual({ ok: true, value: "Anna Nowak i Anna Kowalska" });
    expect(await unmaskFor(`${a} i ${b}`, anna, store)).toEqual({ ok: false, error: "foreign_token" });
    expect(await unmaskFor(`${a} i ${c}`, [anna, other], store)).toEqual({ ok: false, error: "foreign_token" });
    expect(await unmaskFor(c, [], store)).toEqual({ ok: false, error: "foreign_token" });
  });
});

describe("companies", () => {
  it("are tokens unless surely a legal entity", async () => {
    for (const name of ["Ogrody sp. z o.o.", "Ogrody Sp. z o. o.", "Spółka z ograniczoną odpowiedzialnością Ogrody", "Orlen S.A.", "Orlen SA", "Fundacja Las", "Garden GmbH", "Acme Ltd"]) expect([name, isLegalEntity(name)]).toEqual([name, true]);
    for (const name of ["Jan Kowalski", "Usługi Kowalski", "Kowalski i Nowak s.c.", "Kowalski sp. j.", "Kowalski sp.k.", "Salon Asa", "Vincent"]) expect([name, isLegalEntity(name)]).toEqual([name, false]);
    expect(isLegalEntity("Kowalski sp. j.", "0000123456")).toBe(true);
    const out = await mask([company("Usługi Kowalski", { id: "1" }), company("Orlen S.A.", { id: "1" }), company(null, { id: "1" }), company("Jan Kowalski Budownictwo Sp. z o.o.", { id: "1", name: "Jan Kowalski" })], { store: memoryStore().store, hmacKey });
    expect((out as unknown[]).map((v) => (v === null ? null : kindsOnly(v)))).toEqual(["[FIRMA]", "Orlen S.A.", null, "[OSOBA] Budownictwo Sp. z o.o."]);
  });
});

describe("unmask", () => {
  it("turns tokens in arguments back, wherever they stand", async () => {
    const { store } = memoryStore();
    const token = (await mask(pii("EMAIL", "jan@x.example", "1"), { store, hmacKey })) as string;
    expect(await unmask({ q: `do ${token}!`, list: [token], n: 1 }, store)).toEqual({ ok: true, value: { q: "do jan@x.example!", list: ["jan@x.example"], n: 1 } });
    expect(findTokens(`${token} ${token} [EMAIL_short]`)).toEqual([token]);
  });

  it("refuses a token it does not know and leaves other text alone", async () => {
    const { store } = memoryStore();
    expect(await unmask({ q: "[OSOBA_7F3K2Q]" }, store)).toEqual({ ok: false, error: "unknown_token" });
    expect(await unmask({ q: "[OSOBA] $& [x]" }, store)).toEqual({ ok: true, value: { q: "[OSOBA] $& [x]" } });
  });
});
