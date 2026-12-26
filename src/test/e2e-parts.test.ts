import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PARALLEL, PARTS } from "../../e2e/playwright.config";

// Whatever Playwright would take for a test, also in a folder or under another name.
const specs = readdirSync("e2e", { recursive: true, encoding: "utf8" }).filter((file) => !file.startsWith("results") && /\.(spec|test)\.[cm]?[jt]sx?$/.test(file));

it("runs every spec file exactly once, in one part or with the parallel ones", () => {
  expect([...PARALLEL, ...PARTS.flat()].sort()).toEqual(specs.sort());
});

// Another stack on the machine must never be talked to by mistake.
it("leaves every address of a stack to e2e/stack.ts", () => {
  const named = /\b(localhost|127\.0\.0\.1|\[::1\]|fake-ads|greenmail|web|db):\d|\bport: ?["'`]?\d|process\.env\.(BASE_URL|\w*_PORT)\b/;
  const files = readdirSync("e2e").filter((file) => file.endsWith(".ts") && file !== "stack.ts");
  const lines = files.flatMap((file) => readFileSync(`e2e/${file}`, "utf8").split("\n").map((line, i) => `${file}:${i + 1} ${line.trim()}`));
  expect(lines.filter((line) => named.test(line.slice(line.indexOf(" "))))).toEqual([]);
});
