import { describe, expect, it } from "vitest";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { assertAllowed, assertWriteAllowed, ForbiddenCall, type WriteRequest, writeRequest } from "./ads-http";
import { answerInWords } from "./form-words";
import { callNumber, checkForm, CONTACT_FIELDS, isHttpsUrl, type LeadForm, LIVE_FORM_FIELDS, LOST, nativeFormBody, readLiveForm, wordsOf, zernioFormBody } from "./lead-form";

const form = (change: Partial<LeadForm> = {}): LeadForm => ({
  name: "Ogrody 2027",
  locale: "PL_PL",
  higherIntent: true,
  intro: { headline: "Wycena w 1 dzień", text: "Zostaw kontakt.\nOddzwonimy." },
  contact: ["full_name", "phone_number", "zip_code"],
  questions: [
    { text: "Jak duży jest ogród?", kind: "choice", options: ["Do 300 m²", "Ponad 300 m²"] },
    { text: "Kiedy zacząć?", kind: "open", options: [] },
  ],
  privacy: { url: "https://ogrody.example/prywatnosc", text: "Polityka prywatności" },
  consents: { title: "Zgody", text: "Zaznacz, na co się zgadzasz.", boxes: [{ text: "Zgadzam się na telefon.", required: true }, { text: "Chcę newsletter.", required: false }] },
  thankYou: { headline: "Dziękujemy", text: "Oddzwonimy.", button: "website", buttonText: "Zobacz ogrody", website: "https://ogrody.example", phone: "" },
  ...change,
});
const end = (change: Partial<LeadForm["thankYou"]>) => ({ thankYou: { ...form().thankYou, ...change } });
const VARIANTS: [string, LeadForm][] = [
  ["everything", form()],
  ["a call button", form(end({ button: "call", buttonText: "Zadzwoń", website: "", phone: "+48221234567" }))],
  ["no button, intro, consents or own questions", form({ ...end({ button: "none", website: "", text: "" }), intro: { headline: "", text: "" }, consents: { title: "", text: "", boxes: [] }, questions: [] })],
];
const proof = "a".repeat(64);
const row = (source: "native" | "zernio", body: object) => ({ source, objectType: "form", objectId: "form:k", field: "create", after: JSON.stringify(body), currency: null, idempotencyKey: "k", adAccountId: "1001" }) as const;
const nativeWrite = (f: LeadForm) => writeRequest(row("native", nativeFormBody(f, "5001")), { appsecretProof: proof });
const zernioWrite = (f: LeadForm) => writeRequest(row("zernio", zernioFormBody(f, "5001")), { zernioAccountId: "zacc_1" });
/** What Meta answers for a form created with these fields. */
const live = (f: LeadForm, more: object = {}) => {
  const body = nativeFormBody(f, "5001");
  const part = (key: string) => (body[key] ? JSON.parse(body[key]) : undefined);
  return {
    id: "6001",
    name: body.name,
    status: "ACTIVE",
    page_id: "5001",
    locale: body.locale,
    is_optimized_for_quality: body.is_optimized_for_quality === "true",
    questions: part("questions"),
    context_card: part("context_card"),
    legal_content: { privacy_policy: part("privacy_policy"), custom_disclaimer: part("custom_disclaimer") },
    thank_you_page: part("thank_you_page"),
    ...more,
  };
};

describe("the bodies that create a form", () => {
  it.each(VARIANTS)("are the exact ones WRITE_ROUTES takes: %s", (_, f) => {
    expect(checkForm(f).ok).toBe(true);
    const native = nativeWrite(f);
    expect(native).toMatchObject({ method: "POST", path: "/5001/leadgen_forms" });
    expect(native.body).not.toHaveProperty("page_id");
    expect(() => assertWriteAllowed(native)).not.toThrow();
    const zernio = zernioWrite(f);
    expect(zernio).toMatchObject({ method: "POST", path: "/accounts/zacc_1/lead-forms", headers: { "Idempotency-Key": "form:k" } });
    expect(() => assertWriteAllowed(zernio)).not.toThrow();
  });

  it("carry consents nobody has ticked in advance, and a phone number with its country", () => {
    const body = nativeFormBody(form(end({ button: "call", phone: "0048 22 123-45-67" })), "5001");
    expect(JSON.parse(body.custom_disclaimer)).toEqual({
      title: "Zgody",
      body: { text: "Zaznacz, na co się zgadzasz." },
      checkboxes: [
        { key: "zgadzam_sie_na_telefon", text: "Zgadzam się na telefon.", is_required: true, is_checked_by_default: false },
        { key: "chce_newsletter", text: "Chcę newsletter.", is_required: false, is_checked_by_default: false },
      ],
    });
    expect(JSON.parse(body.thank_you_page)).toEqual({ title: "Dziękujemy", body: "Oddzwonimy.", button_type: "CALL_BUSINESS", button_text: "Zobacz ogrody", business_phone_number: "+48221234567", country_code: "PL" });
    expect(body).not.toHaveProperty("follow_up_action_url");
  });

  it("give every question and answer a key of its own, never a contact field's", () => {
    const asked = ["Email", "Budżet?", "budzet", "👍️"].map((text) => ({ text, kind: "open" as const, options: [] }));
    const questions = JSON.parse(nativeFormBody(form({ contact: [], questions: asked }), "5001").questions) as { key: string }[];
    expect(questions.map((q) => q.key)).toEqual(["email_2", "budzet", "budzet_2", "question"]);
  });

  it("keep the words of other scripts in the keys, in a body WRITE_ROUTES takes", () => {
    const texts = ["Який у вас бюджет?", "Йогурт", "ご予算は？", "예산은 얼마입니까?", "ما هي ميزانيتك؟", "आपका बजट क्या है?", "งบประมาณเท่าไหร่"];
    const f = form({ questions: texts.map((text) => ({ text, kind: "open" as const, options: [] })) });
    expect(checkForm(f).ok).toBe(true);
    const keys = (JSON.parse(nativeFormBody(f, "5001").questions) as { key?: string }[]).flatMap((q) => q.key ?? []);
    expect(keys).toEqual(["який_у_вас_бюджет", "йогурт", "ご予算は", "예산은_얼마입니까", "ما_هي_ميزانيتك", "आपका_बजट_क्या_है", "งบประมาณเท่าไหร่"]);
    for (const request of [nativeWrite(f), zernioWrite(f)]) expect(() => assertWriteAllowed(request)).not.toThrow();
  });

  it.each([["natively", nativeFormBody], ["through Zernio", zernioFormBody]])("tell the texts of a lead's keys, %s", (_, body) => {
    const words = wordsOf(JSON.stringify(body(form(), "5001")));
    expect([...words.consents]).toEqual([["zgadzam_sie_na_telefon", "Zgadzam się na telefon."], ["chce_newsletter", "Chcę newsletter."]]);
    const said = (key: string, answer: string) => answerInWords(words, { key, question: key.replace(/_/g, " "), answer });
    expect(said("jak_duzy_jest_ogrod", "ponad_300_m")).toEqual({ question: "Jak duży jest ogród?", answer: "Ponad 300 m²" });
    expect(said("jak_duzy_jest_ogrod", "do_300_m, ponad_300_m").answer).toBe("Do 300 m², Ponad 300 m²");
    expect(said("kiedy_zaczac", "od_razu")).toEqual({ question: "Kiedy zacząć?", answer: "od razu" });
    expect(said("inne_pytanie", "Tak, od_razu")).toEqual({ question: "inne pytanie", answer: "Tak, od razu" });
    expect(wordsOf(JSON.stringify(body(VARIANTS[2][1], "5001")))).toEqual({ questions: new Map(), consents: new Map() });
  });

  const changed = (request: WriteRequest, change: Record<string, unknown>): WriteRequest => ({ ...request, body: { ...request.body, ...change } });
  const [native, zernio] = [nativeWrite(form()), zernioWrite(form())];
  const disclaimer = zernio.body.customDisclaimer as { checkboxes: object[] };
  it.each([
    ["another field", changed(native, { block_display_for_non_targeted_viewer: "true" })],
    ["a ticked consent", changed(native, { custom_disclaimer: String(native.body.custom_disclaimer).replace('"is_checked_by_default":false', '"is_checked_by_default":true') })],
    ["a question type the builder has not", changed(native, { questions: '[{"type":"DOB"}]' })],
    ["an http policy", changed(native, { privacy_policy: '{"url":"http://x.example","link_text":"P"}' })],
    ["another button", changed(native, { thank_you_page: '{"title":"T","button_type":"WHATSAPP","button_text":"W"}' })],
    ["no proof", changed(native, { appsecret_proof: undefined })],
    ["Zernio's staging flag", changed(zernio, { stage: true })],
    ["a consent ticked through Zernio", changed(zernio, { customDisclaimer: { ...disclaimer, checkboxes: disclaimer.checkboxes.map((b) => ({ ...b, isCheckedByDefault: true })) } })],
    ["a phone number next to a website button", changed(zernio, { businessPhoneNumber: "+48221234567" })],
    ["LinkedIn", changed(zernio, { platform: "linkedin" })],
  ])("refuse %s", (_, request) => {
    expect(() => assertWriteAllowed(request)).toThrow(ForbiddenCall);
  });
});

describe("archiving and reading", () => {
  const archive = { source: "native", objectType: "form", objectId: "6001", field: "delete", before: '{"page_id":"5001","status":"active"}', after: "archived", currency: null, idempotencyKey: "k", adAccountId: "1001" } as const;

  it("archives by status natively and by Zernio's delete on the form's own Page", () => {
    const native = writeRequest(archive, { appsecretProof: proof });
    expect(native).toEqual({ service: "meta", method: "POST", path: "/6001", body: { status: "ARCHIVED", appsecret_proof: proof }, headers: {} });
    const zernio = writeRequest({ ...archive, source: "zernio" }, { zernioAccountId: "zacc_1" });
    expect(zernio).toEqual({ service: "zernio", method: "DELETE", path: "/lead-forms/6001", query: { accountId: "zacc_1", pageId: "5001" }, body: {}, headers: {} });
    for (const request of [native, zernio]) expect(() => assertWriteAllowed(request)).not.toThrow();
    expect(() => assertWriteAllowed({ ...zernio, query: { ...zernio.query, stage: "true" } })).toThrow(ForbiddenCall);
    expect(() => writeRequest({ ...archive, after: "deleted" }, { appsecretProof: proof })).toThrow(ForbiddenCall);
  });

  it("reads one form with its fixed fields only", () => {
    expect(() => assertAllowed("meta", "GET", "/6001", { fields: LIVE_FORM_FIELDS, appsecret_proof: "p" })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/lead-forms/6001", { accountId: "zacc_1", pageId: "5001", fields: LIVE_FORM_FIELDS })).not.toThrow();
    expect(() => assertAllowed("zernio", "GET", "/lead-forms/6001", { accountId: "zacc_1", fields: "id,leads" })).toThrow(ForbiddenCall);
    expect(() => assertAllowed("zernio", "DELETE", "/lead-forms/6001", { accountId: "zacc_1" })).toThrow(ForbiddenCall);
    // Zernio takes only these characters in `fields`.
    expect(LIVE_FORM_FIELDS).toMatch(/^[A-Za-z0-9_,{}]{1,2000}$/);
  });
});

describe("a form Meta has, back in the builder", () => {
  it.each(VARIANTS)("comes back as it was sent: %s", (_, f) => {
    const read = readLiveForm(live(f));
    expect(read?.lost.filter((l) => l.code !== "unread")).toEqual([]);
    const { thankYou, ...rest } = f;
    expect(read?.form).toMatchObject({ ...rest, thankYou: { headline: thankYou.headline, text: thankYou.text, button: thankYou.button, website: thankYou.website, phone: thankYou.phone } });
  });

  it("names everything the builder has no place for", () => {
    const f = form(end({ button: "call", website: "", phone: "+48221234567" }));
    const base = live(f);
    const consents = base.legal_content.custom_disclaimer;
    const read = readLiveForm({
      ...base,
      locale: "XX_XX",
      questions: [...base.questions, { type: "DOB", label: "Data urodzenia" }, { type: "CUSTOM", key: "q9", label: "Model", inline_context: "np. X1", conditional_questions_group_id: "9" }],
      question_page_custom_headline: "Kilka pytań",
      context_card: { ...base.context_card, style: "LIST_STYLE", content: ["Szybko", "Tanio"], button_text: "Start", cover_photo: { id: "1" } },
      legal_content: { ...base.legal_content, custom_disclaimer: { ...consents, body: { ...consents.body, url_entities: [{ url: "https://x.example" }] }, checkboxes: consents.checkboxes.map((b: object) => ({ ...b, is_checked_by_default: true })) } },
      thank_you_page: { ...base.thank_you_page, country_code: "DE", enable_messenger: true },
      block_display_for_non_targeted_viewer: true,
      tracking_parameters: [{ key: "a", value: "b" }],
    });
    expect(read?.lost.map((l) => l.code).sort()).toEqual([...LOST].filter((code) => code !== "notice" && code !== "thank_you_button").sort());
    expect(read?.lost.find((l) => l.code === "questions")?.detail).toBe("Data urodzenia");
    expect(read?.lost.find((l) => l.code === "keys")?.detail).toBe("q9");
    expect(read?.form.intro.text).toBe("Szybko\nTanio");
    const other = readLiveForm({ ...live(form({ contact: ["email"] })), legal_content: { custom_disclaimer: { title: "RODO", body: { text: "Administratorem jest…" } } }, thank_you_page: { title: "T", button_type: "WHATSAPP", button_text: "Napisz" } });
    expect(other?.lost).toEqual([{ code: "notice", detail: "RODO" }, { code: "thank_you_button", detail: "Napisz" }]);
    expect(other?.form.thankYou.button).toBe("none");
  });

  it("is read in a moment however long its texts and however many its equal answers are", () => {
    const started = performance.now();
    const base = live(form());
    const marks = readLiveForm({ ...base, questions: Array.from({ length: 200 }, () => ({ type: "CUSTOM", label: `a${"\u0301".repeat(2400)}${"\u0323".repeat(2400)}`, key: "a" })) });
    expect(marks?.lost.find((l) => l.code === "keys")?.detail).toContain("a, a");
    const equal = (n: number) => readLiveForm({ ...base, questions: Array.from({ length: 5 }, () => ({ type: "CUSTOM", label: "Miasto", key: "miasto", options: Array.from({ length: n }, () => ({ value: "Tak", key: "tak" })) })) });
    expect(equal(10_000)?.form.questions[4].options).toHaveLength(10_000);
    // More answers than any form has: it cannot be read, as with more questions than that.
    expect(equal(10_001)).toBeNull();
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("says when leads of a copy would name an answer or a consent differently", () => {
    const base = live(form({ contact: ["email"] }));
    const renamed = (from: string, to: string) => readLiveForm(JSON.parse(JSON.stringify(base).replace(`"key":"${from}"`, `"key":"${to}"`)))?.lost;
    expect(renamed("do_300_m", "small")).toEqual([{ code: "keys" }]);
    expect(renamed("chce_newsletter", "rodo_1")).toEqual([{ code: "keys", detail: "rodo_1" }]);
    expect(renamed("jak_duzy_jest_ogrod", "q1")).toEqual([{ code: "keys", detail: "q1" }]);
  });

  it("takes Meta's second type of postcode and refuses an answer that is no form", () => {
    expect(readLiveForm({ id: "1", questions: [{ type: "POST_CODE" }] })?.form.contact).toEqual(["zip_code"]);
    expect(readLiveForm({ error: {} })).toBeNull();
    expect(readLiveForm({ id: "1", questions: "x" })).toBeNull();
  });
});

describe("checkForm", () => {
  const problems = (f: LeadForm) => {
    const checked = checkForm(f);
    return checked.ok ? {} : checked.problems;
  };

  it("holds Meta's limits: 60 characters in headlines and buttons, 70 in the link, 15 questions", () => {
    const long = "x".repeat(71);
    expect(problems(form({ ...end({ headline: long, buttonText: long }), intro: { headline: long, text: "T" }, privacy: { url: "https://a.example", text: long } }))).toEqual({
      "intro.headline": { code: "too_long", max: 60 },
      "privacy.text": { code: "too_long", max: 70 },
      "thankYou.headline": { code: "too_long", max: 60 },
      "thankYou.buttonText": { code: "too_long", max: 60 },
    });
    const questions = Array.from({ length: 16 }, (_, i) => ({ text: `Q${i}`, kind: "open" as const, options: [] }));
    expect(problems(form({ questions }))).toEqual({ questions: { code: "too_many", max: 15 } });
    expect(checkForm(form({ questions: questions.slice(1), contact: CONTACT_FIELDS })).ok).toBe(true);
  });

  it("says what is missing where", () => {
    expect(problems(form({ name: " ", contact: [], questions: [], intro: { headline: "Tylko nagłówek", text: "" }, privacy: { url: "http://a.example", text: "P" }, ...end({ website: "ogrody" }) }))).toEqual({
      name: { code: "required" },
      "intro.text": { code: "intro_both" },
      "privacy.url": { code: "https" },
      "thankYou.website": { code: "https" },
      ...problems(form({ contact: [], questions: [] })),
    });
    expect(problems(form({ contact: [], questions: [] }))).toEqual({ contact: { code: "asks_nothing" } });
    expect(problems(form({ questions: [{ text: "Rozmiar", kind: "choice", options: ["S"] }, { text: "rozmiar ", kind: "choice", options: ["S", "s"] }] }))).toEqual({
      "questions.0.options": { code: "options_needed" },
      "questions.1.options": { code: "repeated" },
      "questions.1.text": { code: "repeated" },
    });
    expect(problems(form({ consents: { title: "", text: "", boxes: [{ text: "", required: true }] } }))).toMatchObject({ "consents.title": { code: "required" }, "consents.boxes.0.text": { code: "required" } });
    expect(problems(form(end({ button: "call", phone: "22 123 45 67" })))).toEqual({ "thankYou.phone": { code: "phone" } });
    // What the chosen button does not use is not asked for.
    expect(problems(form(end({ button: "none", buttonText: "", website: "", phone: "x" })))).toEqual({});
  });

  it("refuses texts that a lead's keys could not tell apart", () => {
    const start = "Wyrażam zgodę na przetwarzanie moich danych osobowych w celu ";
    const boxes = (...texts: string[]) => form({ consents: { title: "Zgody", text: "Zaznacz.", boxes: texts.map((text) => ({ text, required: false })) } });
    const choice = (...options: string[]) => form({ questions: [{ text: "Budżet", kind: "choice", options }] });
    const open = (...texts: string[]) => form({ questions: texts.map((text) => ({ text, kind: "open", options: [] })) });
    expect(problems(boxes(`${start}kontaktu.`, `${start}marketingu.`))).toEqual({ "consents.boxes.1.text": { code: "alike" } });
    expect(problems(boxes(`Kontakt: ${start}kontaktu.`, `Marketing: ${start}marketingu.`))).toEqual({});
    expect(problems(choice("< 5 000 zł", "> 5 000 zł"))).toEqual({ "questions.0.options": { code: "alike" } });
    expect(problems(choice("👍", "Nie"))).toEqual({ "questions.0.options": { code: "no_words" } });
    expect(problems(open("Budżet?", "budzet", "???"))).toEqual({ "questions.1.text": { code: "alike" }, "questions.2.text": { code: "no_words" } });
    expect(problems(choice("до 5000", "понад 5000"))).toEqual({});
  });

  it("takes only an address that is clean as it stands", () => {
    for (const url of ["https://firma.pl", "HTTPS://firma.pl/a?b=1#c", "https://żółw.pl/ścieżka"]) expect([url, isHttpsUrl(url)]).toEqual([url, true]);
    for (const url of ["http://firma.pl", "https:firma.pl/x", "https:\\\\firma.pl", "https:///firma.pl", "https://firma.pl\\x", "https://firma.pl/a b", "https://firma.pl/\nx", " https://firma.pl", "https://firma.pl/\u0001", "https://a:b@firma.pl", "https://localhost", "javascript:alert(1)"]) expect([url, isHttpsUrl(url)]).toEqual([url, false]);
    expect(problems(form(end({ website: "https://ogrody.example/\nx" })))).toEqual({ "thankYou.website": { code: "https" } });
  });

  it("knows a number's country by its calling code", () => {
    expect(callNumber("+48 22 123 45 67")).toEqual({ phone: "+48221234567", country: "PL" });
    expect(callNumber("+420 224 000 000")?.country).toBe("CZ");
    expect(callNumber("+999 123 456 78")).toBeNull();
  });
});

it("has words for every problem and everything a copy loses, in both languages", () => {
  for (const { forms } of [pl, en]) {
    expect(Object.keys(forms.lost).filter((k) => k !== "withDetail").sort()).toEqual([...LOST].sort());
    for (const code of ["required", "too_long", "too_many", "characters", "https", "intro_both", "options_needed", "repeated", "alike", "no_words", "phone", "asks_nothing"]) expect(forms.problems).toHaveProperty(code);
  }
});
