import { describe, expect, it } from "vitest";
import { copiedFlags, copiedPassage, copiedPlaces, runsOf } from "./copied-words";

const THEIRS = "Nie masz czasu? Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień. Zadzwoń!";

it("finds seven words in a row, whatever their case, accents, marks and line breaks", () => {
  expect(copiedPassage("U nas: ZAKLADAMY automatyczne – nawadnianie,\ni robota koszącego W jeden dzień, od ręki.", [THEIRS], [])).toBe("ZAKLADAMY automatyczne – nawadnianie,\ni robota koszącego W jeden dzień");
  expect(copiedPassage("Zakładamy automatyczne nawadnianie i robota koszącego", [THEIRS], [])).toBeNull();
  expect(copiedPassage("W jeden dzień zakładamy nawadnianie, automatyczne i bez robota koszącego.", [THEIRS], [])).toBeNull();
});

it("does not count numbers, on either side", () => {
  expect(copiedPassage("Tylko 50 zł za kurs 3 dni online", ["Tylko 99 zł za kurs 5 dni online"], [])).toBeNull();
  expect(copiedPassage("Zakładamy 2 automatyczne nawadnianie i 1 robota koszącego w jeden dzień", [THEIRS], [])).not.toBeNull();
});

it("leaves us our own words, and does not join two texts of the other ad into one", () => {
  expect(copiedPassage(THEIRS, [THEIRS], ["Od 2009 roku zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień."])).toMatch(/^Nie masz czasu/);
  expect(copiedPassage("Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień.", [THEIRS], ["zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień"])).toBeNull();
  expect(copiedPassage("jeden dwa trzy cztery pięć sześć siedem", ["jeden dwa trzy cztery", "pięć sześć siedem"], [])).toBeNull();
});

it("keeps the other ad as something nobody can read", () => {
  const kept = [...runsOf([THEIRS])];
  expect(kept).toHaveLength(7);
  for (const run of kept) expect(run).toMatch(/^[\w-]{12}$/);
});

it("marks every place of a package that repeats the ad", () => {
  const ad = { angle: "", hook: "Nasze", primaryText: `Dzień dobry. ${THEIRS}`, headline: "Nasz nagłówek", description: "", cta: "learn_more" as const, image: { concept: "", onImageText: "", style: "" }, compliance: [] };
  const form = { type: "more_volume" as const, reason: "", intro: { headline: "", text: THEIRS }, prefill: ["email" as const], questions: [], privacyNote: "", thankYou: { headline: "", text: "", cta: "" } };
  const flags = copiedFlags({ ads: [{ ...ad, primaryText: "Nasz tekst" }, ad], form }, runsOf([THEIRS]), []);
  expect(flags.map((f) => [f.ad, f.field, f.message])).toEqual([[1, "primaryText", "copied_words"], [null, "form", "copied_words"]]);
  expect(flags[0].text).toMatch(/^Nie masz czasu.*dzień. Zadzwoń$/);
});

it("sees through styled letters and invisible characters, on either side, and cuts the passage where it stands", () => {
  const plain = "Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień";
  const styled = "𝗪𝗲 𝗶𝗻𝘀𝘁𝗮𝗹𝗹 𝗮𝘂𝘁𝗼𝗺𝗮𝘁𝗶𝗰 𝘄𝗮𝘁𝗲𝗿𝗶𝗻𝗴 𝗮𝗻𝗱 𝗺𝗼𝘄𝗶𝗻𝗴 𝗿𝗼𝗯𝗼𝘁𝘀";
  expect(copiedPassage("🌱 Now: we install automatic watering and mowing robots!", [styled], [])).toBe("we install automatic watering and mowing robots");
  expect(copiedPassage(`🌱 Now: ${styled}!`, ["We install automatic watering and mowing robots"], [])).toBe(styled);
  const hidden = plain.replace("automatyczne", "auto\u00adma\u200btyczne").replace("robota", "ro\u2060bota").replace("dzień", "dzien\u0301");
  expect(copiedPassage(`Tak: ${plain}.`, [hidden], [])).toBe(plain);
  expect(copiedPassage(`Tak: ${hidden}.`, [plain], [])).toBe(hidden);
  expect(copiedPassage("Oﬁcjalny ﬁlm o ogrodzie pełnym zielonych roślin latem", ["Oficjalny film o ogrodzie pełnym zielonych roślin latem"], [])).toBe("Oﬁcjalny ﬁlm o ogrodzie pełnym zielonych roślin latem");
});

it("does not take emoji for words, whatever invisible characters they carry", () => {
  const plain = "Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień";
  expect(copiedPassage(plain, ["Zakładamy automatyczne nawadnianie ❤️ i robota koszącego w jeden dzień"], [])).toBe(plain);
  expect(copiedPassage("✔️ szybko ✔️ tanio ✔️ solidnie ✔️", ["✔️ szybko ✔️ tanio ✔️ solidnie ✔️"], [])).toBeNull();
  expect(copiedPassage("✔️✔️ ✔️ ✔️ ✔️ ✔️ ✔️ nasze", ["✔️ ✔️ ✔️ ✔️ ✔️ ✔️ ✔️ cudze"], [])).toBeNull();
});

it("marks each text of the form, with a passage the database takes", () => {
  const long = Array.from({ length: 60 }, () => "ogród🌱").join(" ");
  const form = { type: "more_volume" as const, reason: "", intro: { headline: "", text: THEIRS }, prefill: ["email" as const], questions: [{ text: "Jaki?", kind: "multiple_choice" as const, options: ["Zakładamy automatyczne nawadnianie i robota koszącego w jeden dzień"], qualifying: true, condition: "" }], privacyNote: "", thankYou: { headline: "", text: long, cta: "" } };
  const flags = copiedFlags({ ads: [], form }, runsOf([THEIRS, long]), []);
  expect(flags.map((f) => f.field)).toEqual(["form", "form", "form"]);
  for (const { text } of flags) expect(text).toBe(text?.toWellFormed());
});

describe("copiedPlaces", () => {
  const flag = (ad: number | null, field: string, text: string) => ({ ad, field, message: "copied_words" as const, text });
  const question = (text: string) => ({ text, kind: "short_answer" as const, options: [], qualifying: false, condition: "" });
  const form = { type: "more_volume" as const, reason: "", intro: { headline: "", text: "cudzy wstęp" }, prefill: ["email" as const], questions: [question("Nasze?"), question("cudze pytanie")], privacyNote: "", thankYou: { headline: "", text: "", cta: "" } };
  const versions = [
    { id: "v1", pkg: { form }, flags: [flag(0, "onImageText", "stary napis")] },
    { id: "v2", pkg: { form }, flags: [flag(0, "headline", "cudzy nagłówek"), flag(1, "primaryText", "inny tekst"), flag(0, "onImageText", "cudzy napis"), flag(null, "form", "cudzy wstęp"), flag(null, "form", "cudze pytanie")] },
  ];
  const images = [{ id: "own", versionId: "v2", adIndex: 0, format: "upload" }, { id: "drawn", versionId: "v1", adIndex: 0, format: "square" }];
  const placed = (chosen: object) => ({ form: chosen }) as never;
  const at = (flow: object) => copiedPlaces({ flow: { goal: "leads", pick: { versionId: "v2", adIndex: 0 }, imageId: null, place: null, ...flow }, versions, images }).map(({ where, passage }) => `${where}: ${passage}`);

  it("names every place people would read it, and only of the picked text", () => {
    expect(at({})).toEqual(["passage: cudzy nagłówek", "picture: cudzy napis", "form: cudzy wstęp", "form: cudze pytanie"]);
    expect(at({ pick: null })).toEqual([]);
  });

  it("goes by the picture that was chosen, not by the words meant for one", () => {
    expect(at({ imageId: "own" })).toEqual(["passage: cudzy nagłówek", "form: cudzy wstęp", "form: cudze pytanie"]);
    expect(at({ imageId: "drawn" })).toContain("picture: stary napis");
    // The cover of an own video is not among the ad's pictures.
    expect(at({ imageId: "cover" }).filter((place) => place.startsWith("picture"))).toEqual([]);
  });

  it("goes by the form that is used", () => {
    const forms = (flow: object) => at(flow).filter((place) => place.startsWith("form"));
    expect(forms({ place: placed({ kind: "new", questions: [0] }) })).toEqual(["form: cudzy wstęp"]);
    expect(forms({ place: placed({ kind: "existing", id: "1" }) })).toEqual([]);
    expect(forms({ goal: "traffic" })).toEqual([]);
  });
});
