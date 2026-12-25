import { describe, expect, it } from "vitest";
import { detailParts, partialJson, textParts } from "./parts";

const ad = (n: number, headline = `Nagłówek ${n}`) => ({ angle: "a", hook: "h", primaryText: `Tekst ${n}: "zielony" trawnik\nbez pracy.`, headline, description: "Wycena", cta: "get_quote", image: { concept: "Ogród o zachodzie", onImageText: "", style: "" }, compliance: [] });
const answer = JSON.stringify({ analysis: null, hooks: [{ text: 'a}],"b' }], ads: [ad(1), ad(2, "Nagłówek o wiele dłuższy, niż Meta potrafi pokazać"), ad(3)], form: { type: "more_volume" } });

describe("partialJson", () => {
  it("reads every start of an answer, and never loses words it has shown", () => {
    const escaped = '```json\n{"a":[1,true,{"b":"x \\"y\\" \\u0119 \\ud83c\\udf3f \\\\"}],"c":"z","d":{}}\n```';
    let shown = "";
    for (let end = 0; end <= escaped.length; end++) {
      const read = partialJson(escaped.slice(0, end));
      const list = read?.value.a as { b?: string }[] | undefined;
      const b = list?.[2]?.b ?? "";
      expect(b.startsWith(shown.slice(0, -2)) && b.length >= shown.length - 2, `${end}: ${b}`).toBe(true);
      shown = b;
    }
    expect(partialJson(escaped)).toEqual({ value: { a: [1, true, { b: 'x "y" ę 🌿 \\' }], c: "z", d: {} }, whole: true });
    expect(partialJson(escaped.slice(0, -6))?.whole).toBe(false);
  });

  it("is null for an answer that is no object, and stops at what is broken", () => {
    expect(partialJson("Oto teksty")).toBeNull();
    expect(partialJson("{broken")).toEqual({ value: {}, whole: false });
    expect(partialJson('{"a":"b" "c"}')).toBeNull();
  });
});

describe("textParts", () => {
  it("has a text finished once the next one begins, whole and within Meta's limits", () => {
    expect(textParts(answer.slice(0, answer.indexOf('"ads"')), "leads")).toEqual([]);
    const second = textParts(answer.slice(0, answer.indexOf("dłuższy")), "leads");
    expect(second.map((part) => Boolean(part.ad))).toEqual([true, false]);
    expect(second[0].text).toEqual({ primaryText: 'Tekst 1: "zielony" trawnik\nbez pracy.', headline: "Nagłówek 1", description: "Wycena", cta: "get_quote" });
    expect(second[1].text).toEqual({ primaryText: 'Tekst 2: "zielony" trawnik\nbez pracy.', headline: "Nagłówek o wiele ", description: "", cta: null });
    const third = textParts(answer.slice(0, answer.lastIndexOf("Nagłówek 3")), "leads");
    expect(third[1].ad?.headline).toBe("Nagłówek o wiele dłuższy, niż Meta…");
    // The last one is finished when the form begins, or, without a form, with the answer.
    expect(textParts(answer.slice(0, answer.indexOf('"form"') + 9), "leads").every((part) => part.ad)).toBe(true);
    const formless = JSON.stringify({ hooks: [], ads: [ad(1)] });
    expect(textParts(formless.slice(0, -1), "traffic")[0].ad).toBeNull();
    expect(textParts(formless, "traffic")[0].ad).not.toBeNull();
  });

  it("never offers one that is not whole, and gives another goal's button away", () => {
    const wrong = JSON.stringify({ ads: [{ ...ad(1), image: {} }, null, ad(3)], form: {} });
    expect(textParts(wrong, "leads").map((part) => Boolean(part.ad))).toEqual([false, false, true]);
    expect(textParts(JSON.stringify({ ads: [ad(1)] }), "messages")[0].ad?.cta).toBe("send_message");
  });
});

describe("detailParts", () => {
  it("has the finished details and the one being written, and nothing it does not know", () => {
    expect(detailParts('{"offerName":" Ogród ","secret":"x","avatar":"Właśc')).toEqual({ finished: { offerName: "Ogród" }, now: { key: "avatar", text: "Właśc" } });
    expect(detailParts('{"offerName":"Ogród","avatar":7}')).toEqual({ finished: { offerName: "Ogród", avatar: "" } });
    expect(detailParts("")).toEqual({ finished: {} });
  });
});
