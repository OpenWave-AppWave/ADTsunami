import { expect, it } from "vitest";
import { order, problems, read } from "../../scripts/gate-check.mjs";

const spec = (title: string, status: string, ...results: string[]) => ({ title, tests: [{ projectName: "app", status, results: results.map((s) => ({ status: s })) }] });
const report = (...specs: ReturnType<typeof spec>[]) => read.playwright({ suites: [{ title: "a.spec.ts", specs: [], suites: [{ title: "phase", specs }] }] });
const listed = report(spec("one", "skipped"), spec("two", "skipped"));

it("is content only when every listed test ran once and passed", () => {
  const one = spec("one", "expected", "passed");
  expect(problems(listed, report(one, spec("two", "expected", "passed")))).toEqual([]);
  expect(problems(listed, report(one))).toEqual(["did not run: app › a.spec.ts › phase › two"]);
  expect(problems(listed, [...report(one, spec("two", "expected", "passed")), ...report(one)])).toEqual(["ran more often than it is listed: app › a.spec.ts › phase › one"]);
  for (const bad of [spec("two", "skipped", "skipped"), spec("two", "skipped"), spec("two", "flaky", "failed", "passed"), spec("two", "unexpected", "failed"), spec("two", "expected", "failed")]) {
    expect(problems(listed, report(one, bad)), JSON.stringify(bad)).toHaveLength(1);
  }
  expect(problems([], [])).toEqual(["nothing is listed"]);
});

it("matches Vitest's list with its results, tests of one name counted", () => {
  const file = `${process.cwd()}/src/a.db.test.ts`;
  const list = read.vitest([{ file, name: "group > same" }, { file, name: "group > same" }]);
  const ran = (...statuses: string[]) => read.vitest({ testResults: [{ name: file, assertionResults: statuses.map((status) => ({ ancestorTitles: ["group"], title: "same", status })) }] });
  expect(problems(list, ran("passed", "passed"))).toEqual([]);
  expect(problems(list, ran("passed"))).toEqual(["did not run: src/a.db.test.ts › group > same"]);
  expect(problems(list, ran("passed", "pending"))).toEqual(["pending: src/a.db.test.ts › group > same"]);
});

it("names the files in the order they began", () => {
  const file = (name: string, startTime: number) => ({ name: `${process.cwd()}/src/${name}`, startTime, assertionResults: [{ ancestorTitles: [], title: "x", status: "passed" }] });
  expect(order(read.vitest({ testResults: [file("b.db.test.ts", 3), file("c.db.test.ts", 1), file("a.db.test.ts", 2)] }))).toEqual(["src/c.db.test.ts", "src/a.db.test.ts", "src/b.db.test.ts"]);
  const suite = (name: string, ...starts: string[]) => ({ title: name, file: name, specs: starts.map((startTime) => ({ title: startTime, tests: [{ projectName: "p", status: "expected", results: [{ status: "passed", startTime }] }] })) });
  expect(order(read.playwright({ suites: [suite("a.spec.ts", "2026-12-26T09:02:00Z", "2026-12-26T09:05:00Z"), suite("b.spec.ts", "2026-12-26T09:01:00Z"), suite("c.spec.ts")] }))).toEqual(["b.spec.ts", "a.spec.ts"]);
});
