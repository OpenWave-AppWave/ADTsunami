import { expect, it } from "vitest";
import { answered } from "./answered";

it("an action without an answer is a failure to show, an answer stays as it is", async () => {
  expect(await answered(Promise.reject(new TypeError("Failed to fetch")))).toEqual({ ok: false, error: "network" });
  expect(await answered(Promise.resolve({ ok: false, error: "invalid" }))).toEqual({ ok: false, error: "invalid" });
});
