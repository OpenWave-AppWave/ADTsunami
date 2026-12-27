import { expect, it } from "vitest";
import { nextOf, versionsOf } from "./versions";

it("goes through every version once, the member's own last, and starts over", () => {
  const all = versionsOf(["One", "Two ", "One", ""], "Mine");
  expect(all).toEqual(["One", "Two", "Mine"]);
  expect(["Something typed", "One", "Two", "Mine"].map((now) => nextOf(all, now))).toEqual(["One", "Two", "Mine", "One"]);
  expect(versionsOf(["One"], "One")).toEqual(["One"]);
  expect(nextOf([], "x")).toBeUndefined();
});
