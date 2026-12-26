import { expect, it, vi } from "vitest";
import { eachAlone } from "./each-alone";

it("goes on after one that fails, logs no values, and stops when told to", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const done: number[] = [];
  const work = async (n: number) => {
    if (n === 1) throw new TypeError("anna@klient.example");
    done.push(n);
  };
  await eachAlone("ads-sync: account", [1, 2, 3], work);
  expect(done).toEqual([2, 3]);
  expect(log.mock.calls).toEqual([[expect.stringMatching(/^ads-sync: account failed: TypeError\n {4}at .*each-alone\.test\.ts:\d+:\d+/)]]);
  expect(String(log.mock.calls)).not.toContain("anna");

  const stop = new AbortController();
  await expect(eachAlone("x", [1, 2], async () => void stop.abort(new Error("stopped")), stop.signal)).rejects.toThrow("stopped");
  // A failure that comes from being stopped is not one of the item's.
  await expect(eachAlone("x", [1], async () => Promise.reject(new Error("cut")), stop.signal)).rejects.toThrow("stopped");
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});
