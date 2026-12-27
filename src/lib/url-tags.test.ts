import { describe, expect, it } from "vitest";
import { addedTags, MAX_TAGS, TAG_PLACEHOLDERS, taggedAddress, tagsOf, tagsText, takenTags, urlTags, USUAL_TAGS, zernioTags } from "./url-tags";

const fits = (...tags: [string, string][]) => urlTags.safeParse(tags.map(([key, value]) => ({ key, value }))).success;

describe("parameters of an ad's address (feature 035)", () => {
  it("take Meta's own placeholders and no others", () => {
    expect(urlTags.safeParse(USUAL_TAGS).success).toBe(true);
    for (const name of TAG_PLACEHOLDERS) expect(fits(["a", `x_{{${name}}}`]), name).toBe(true);
    for (const value of ["{{lead.email}}", "{{ad.id}", "{ad.id}", "{{ad.id }}", "{{{{ad.id}}}}", "{{Ad.id}}", "%7B%7Blead.email%7D%7D", "{{ad.{{ad.id}}name}}", "{{campaign.{{campaign.id}}name}}"]) expect(fits(["a", value]), value).toBe(false);
  });

  it("take only what cannot leave its place in the address", () => {
    for (const value of ["wiosna-2026_a.b~c|d", "zielony%20trawnik+2", "%C5%82"]) expect(fits(["a", value]), value).toBe(true);
    for (const value of ["", "a b", "a&b", "a#b", "a=b", "a/b", "ł", "100%", "%0A", "https%3A%2F%2Fzly.example", "%FF"]) expect(fits(["a", value]), value).toBe(false);
    for (const key of ["", "a b", "a=b", "a&b", "{{ad.id}}"]) expect(fits([key, "b"]), key).toBe(false);
  });

  it("are up to 10, 500 characters together, and none twice", () => {
    const many = (n: number, length: number) => Array.from({ length: n }, (_, i): [string, string] => [`k${i}`, "a".repeat(length)]);
    expect(fits(...many(MAX_TAGS, 5))).toBe(true);
    expect(fits(...many(MAX_TAGS + 1, 5))).toBe(false);
    // "k0=" and the value, with an "&" between two.
    expect(fits(["k0", "a".repeat(246)], ["k1", "a".repeat(247)])).toBe(true);
    expect(fits(["k0", "a".repeat(247)], ["k1", "a".repeat(247)])).toBe(false);
    expect(fits(["utm_source", "a"], ["UTM_SOURCE", "b"])).toBe(false);
  });

  it("show the whole address, each parameter once", () => {
    const tags = [{ key: "utm_source", value: "fb" }, { key: "utm_medium", value: "paid" }];
    expect(taggedAddress("https://a.pl/x", tags)).toBe("https://a.pl/x?utm_source=fb&utm_medium=paid");
    expect(taggedAddress("https://a.pl/x?utm_source=www#cena", tags)).toBe("https://a.pl/x?utm_source=www&utm_medium=paid#cena");
    expect(takenTags("https://a.pl/x?utm_source=www", tags)).toEqual(["utm_source"]);
    expect(addedTags("nie adres", tags)).toEqual(tags);
  });

  it("are read back from Meta's text without what we would not write, and go to Zernio decoded", () => {
    expect(tagsOf("utm_source=fb&utm_medium=&x&ref={{lead.id}}&utm_campaign={{campaign.name}}")).toEqual([{ key: "utm_source", value: "fb" }, { key: "utm_campaign", value: "{{campaign.name}}" }]);
    expect(tagsOf("")).toEqual([]);
    expect(tagsOf(tagsText(USUAL_TAGS))).toEqual(USUAL_TAGS);
    expect(zernioTags([{ key: "a", value: "%C5%82+{{ad.id}}" }])).toEqual([{ key: "a", value: "ł {{ad.id}}" }]);
  });
});
