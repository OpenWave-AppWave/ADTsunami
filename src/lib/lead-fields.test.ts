import { describe, expect, it } from "vitest";
import { humaniseAnswer, mapConsents, mapLeadFields } from "./lead-fields";

describe("mapLeadFields", () => {
  it("takes contact data from Meta's standard names and keeps every other field as an answer", () => {
    const result = mapLeadFields([
      { name: "full_name", values: ["Anna Nowak"] },
      { name: "email", values: ["anna@example.com"] },
      { name: "phone_number", values: ["+48600100200"] },
      { name: "city", values: ["Kraków"] },
      { name: "what_services_interest_you?", values: ["SEO", "Ads"] },
    ]);
    expect(result).toEqual({
      fullName: "Anna Nowak",
      email: "anna@example.com",
      phone: "+48600100200",
      answers: [
        { key: "city", question: "city", answer: "Kraków" },
        { key: "what_services_interest_you?", question: "what services interest you?", answer: "SEO, Ads" },
      ],
    });
  });

  it("joins first and last name and reads Zernio's fields object", () => {
    expect(mapLeadFields({ first_name: "Jan", last_name: "Kowalski", EMAIL: "jan@example.com", budget: 5000, empty: "", tags: ["a", "b"] })).toEqual({
      fullName: "Jan Kowalski",
      email: "jan@example.com",
      phone: null,
      answers: [
        { key: "budget", question: "budget", answer: "5000" },
        { key: "tags", question: "tags", answer: "a, b" },
      ],
    });
  });

  it("caps answers at 2,000 characters and 50 answers, contact fields at 200, and skips malformed items", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ name: `q${i}`, values: ["x".repeat(3000)] }));
    const result = mapLeadFields([{ name: "email", values: ["e".repeat(500)] }, { values: ["no name"] }, null, "junk", ...many]);
    expect(result.answers).toHaveLength(50);
    expect(result.answers[0].answer).toHaveLength(2000);
    expect(result.email).toHaveLength(200);
  });

  it("returns nothing for missing content", () => {
    expect(mapLeadFields(null)).toEqual({ fullName: null, email: null, phone: null, answers: [] });
  });
});

describe("mapConsents", () => {
  it("reads Meta's disclaimer responses", () => {
    expect(mapConsents([{ checkbox_key: "marketing", is_checked: "1" }, { checkbox_key: "terms", is_checked: false }, { other: 1 }])).toEqual([
      { key: "marketing", checked: true },
      { key: "terms", checked: false },
    ]);
    expect(mapConsents(null)).toBeNull();
    expect(mapConsents([])).toBeNull();
  });
});

describe("humaniseAnswer", () => {
  it("turns option codes into words, part by part, and leaves free text as typed", () => {
    expect(humaniseAnswer("zbieranie_dokumentow_od_klientow")).toBe("zbieranie dokumentow od klientow");
    expect(humaniseAnswer("opcja_a, opcja_b")).toBe("opcja a, opcja b");
    expect(humaniseAnswer("Mam pytanie o cenę_netto i termin")).toBe("Mam pytanie o cenę_netto i termin");
    expect(humaniseAnswer("snake_case_user@example.com")).toBe("snake_case_user@example.com");
    expect(humaniseAnswer("_leading")).toBe("_leading");
  });
});
