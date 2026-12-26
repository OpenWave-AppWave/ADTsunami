import { describe, expect, it } from "vitest";
import { leavesBackTo, leavesTo } from "./leaving";

const HERE = "https://app.example/campaigns/edit/ad/1?from=%2Fads%2F1";
const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
const link = (href: string, more: { target?: string; download?: string } = {}) => ({ href: new URL(href, HERE).href, target: "", download: "", ...more });

describe("a click that leaves a form with unsaved words", () => {
  it("is one to another page of the app, with its query and place", () => {
    expect(leavesTo(link("/leads?view=today#list"), click, HERE)).toBe("/leads?view=today#list");
    // The same path with another query is another view of the page: its fields start anew.
    expect(leavesTo(link("?from=%2F"), click, HERE)).toBe("/campaigns/edit/ad/1?from=%2F");
  });

  it("is none when the page stays open: another tab, a file, a place on it, a key held down", () => {
    expect(leavesTo(link("/leads", { target: "_blank" }), click, HERE)).toBeNull();
    expect(leavesTo(link("/export.csv", { download: "x.csv" }), click, HERE)).toBeNull();
    expect(leavesTo(link("/api/reports/1/file"), click, HERE)).toBeNull();
    expect(leavesTo(link(`${HERE}#ad-text`), click, HERE)).toBeNull();
    for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"] as const) expect(leavesTo(link("/leads"), { ...click, [key]: true }, HERE), key).toBeNull();
    expect(leavesTo(link("/leads"), { ...click, button: 1 }, HERE)).toBeNull();
  });

  it("is none when only the rest of a transcript opens or closes: the forms beside it stay", () => {
    const lead = "https://app.example/leads/1";
    expect(leavesTo(link(`${lead}?transcript=2`), click, lead)).toBeNull();
    expect(leavesTo(link(lead), click, `${lead}?transcript=2`)).toBeNull();
    expect(leavesTo(link("/leads/3?transcript=2"), click, lead)).toBe("/leads/3?transcript=2");
    // Every other query is another view: the steps of a new ad differ by it alone.
    expect(leavesTo(link("/generator/1?step=3"), click, "https://app.example/generator/1?step=4")).toBe("/generator/1?step=3");
  });

  it("is left to the browser when it goes to another site", () => {
    expect(leavesTo(link("https://business.facebook.com/x"), click, HERE)).toBeNull();
  });
});

describe("Back or Forward that leaves a form with unsaved words", () => {
  const back = (url: string, more = {}, destination = {}) => leavesBackTo({ navigationType: "traverse", cancelable: true, destination: { key: "entry", url: new URL(url, HERE).href, sameDocument: true, ...destination }, ...more }, HERE);

  it("is one to another page or view, however many steps away", () => {
    expect(back("/ads/1")).toBe("entry");
    expect(back("/campaigns/edit/ad/1?from=%2F")).toBe("entry");
  });

  it("is none on the same page, for the router's own steps, and where the browser asks or decides", () => {
    expect(back(`${HERE}#ad-text`)).toBeNull();
    expect(back(`${HERE}&transcript=2`)).toBeNull();
    expect(back("/ads/1", { navigationType: "push" })).toBeNull();
    expect(back("/ads/1", {}, { sameDocument: false })).toBeNull();
    expect(back("/ads/1", { cancelable: false })).toBeNull();
  });
});
