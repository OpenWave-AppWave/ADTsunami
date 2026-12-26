import { describe, expect, it } from "vitest";
import { leavesTo } from "./leaving";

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

  it("is left to the browser when it goes to another site", () => {
    expect(leavesTo(link("https://business.facebook.com/x"), click, HERE)).toBeNull();
  });
});
