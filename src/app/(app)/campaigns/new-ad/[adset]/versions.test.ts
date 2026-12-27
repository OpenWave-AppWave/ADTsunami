import { expect, it } from "vitest";
import { nextOf, versionsOf } from "./versions";

it("goes through every version once, the member's own last, and starts over", () => {
  const all = versionsOf(["One", "Two ", "One", ""], ["Mine", "Mine too"]);
  expect(all).toEqual(["One", "Two", "Mine", "Mine too"]);
  expect(["Something typed", "One", "Two", "Mine", "Mine too"].map((now) => nextOf(all, now))).toEqual(["One", "Two", "Mine", "Mine too", "One"]);
  expect(versionsOf(["One"], ["One"])).toEqual(["One"]);
  expect(nextOf([], "x")).toBeUndefined();
});
