import { expect, it } from "vitest";
import { readCapped } from "./read-capped";

/** A body that never ends, and how much of it was asked for. */
function endless(piece = 1000) {
  let sent = 0;
  const stream = new ReadableStream({ pull: (c) => void ((sent += piece), c.enqueue(new Uint8Array(piece))) }, { highWaterMark: 0 });
  return { response: new Response(stream), sent: () => sent };
}

it("reads up to the limit and not a piece further", async () => {
  expect((await readCapped(new Response("żółć"), 8))?.toString()).toBe("żółć");
  expect(await readCapped(new Response("żółćx"), 8)).toBe(false);
  const body = endless();
  expect(await readCapped(body.response, 5000)).toBe(false);
  expect(body.sent()).toBe(6000);
  // Said to be too long: not read at all.
  expect(await readCapped(new Response("x", { headers: { "content-length": "9" } }), 8)).toBe(false);
  expect(await readCapped(new Response(new ReadableStream({ pull: (c) => c.error(new Error("x")) })), 8)).toBeNull();
});
