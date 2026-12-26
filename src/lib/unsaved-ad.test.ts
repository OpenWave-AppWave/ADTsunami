import { afterEach, expect, it, vi } from "vitest";
import { forgetUnsavedAds, unsavedAdKey } from "./unsaved-ad";

afterEach(() => vi.unstubAllGlobals());

/** A tab's storage with an unsaved ad of two members and something else in it. */
const tab = () => {
  const kept: Record<string, string> = { [unsavedAdKey("ala", "")]: "1", [unsavedAdKey("ala", "?goal=sales")]: "2", [unsavedAdKey("ola", "")]: "3", other: "4" };
  Object.defineProperty(kept, "removeItem", { value: (key: string) => delete kept[key], enumerable: false });
  vi.stubGlobal("sessionStorage", kept);
  return kept;
};

it("leaves nothing of a member behind once nobody is signed in", () => {
  const kept = tab();
  forgetUnsavedAds();
  expect(kept).toEqual({ other: "4" });
});

it("keeps only the signed-in member's own", () => {
  const kept = tab();
  forgetUnsavedAds("ala");
  expect(Object.keys(kept)).toEqual(["new-ad:ala", "new-ad:ala?goal=sales", "other"]);
});
