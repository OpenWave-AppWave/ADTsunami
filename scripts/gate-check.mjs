// Whether every test that is listed really ran, once and green: exit codes say nothing of a test nobody started.
// node scripts/gate-check.mjs playwright|vitest <the list> <a report>...
// node scripts/gate-check.mjs playwright|vitest order <a report>: its files in the order they began, to repeat a red run.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { argv, exit } from "node:process";
import { fileURLToPath } from "node:url";

const inSuites = (suites, path = []) =>
  suites.flatMap((suite) => [
    ...(suite.specs ?? []).flatMap((spec) =>
      spec.tests.map((test) => ({
        name: [test.projectName, ...path, suite.title, spec.title].join(" › "),
        // One result that passed: not skipped, not tried again, not flaky.
        file: suite.file,
        began: Date.parse(test.results[0]?.startTime),
        outcome: test.status === "expected" && test.results.length === 1 ? test.results[0].status : `${test.status} after ${test.results.length} tries`,
      })),
    ),
    ...inSuites(suite.suites ?? [], [...path, suite.title]),
  ]);

/** Tests as `{ name, outcome }`, from what each runner writes; a list has no outcomes. */
export const read = {
  playwright: (json) => inSuites(json.suites),
  vitest: (json) =>
    Array.isArray(json)
      ? json.map((test) => ({ name: `${relative("", test.file)} › ${test.name}` }))
      : json.testResults.flatMap((file) => file.assertionResults.map((test) => ({ name: `${relative("", file.name)} › ${[...test.ancestorTitles, test.title].join(" > ")}`, file: relative("", file.name), began: file.startTime, outcome: test.status }))),
};

/** The files that ran, by when each began. */
export function order(ran) {
  const first = new Map();
  for (const { file, began } of ran) if (began) first.set(file, Math.min(began, first.get(file) ?? began));
  return [...first].sort((a, b) => a[1] - b[1]).map(([file]) => file);
}

/** What is wrong, a line each. Two tests of one name are two tests. */
export function problems(listed, ran) {
  const left = new Map();
  for (const { name } of listed) left.set(name, (left.get(name) ?? 0) + 1);
  for (const { name } of ran) left.set(name, (left.get(name) ?? 0) - 1);
  return [
    ...(listed.length ? [] : ["nothing is listed"]),
    ...[...left].filter(([, n]) => n > 0).map(([name]) => `did not run: ${name}`),
    ...[...left].filter(([, n]) => n < 0).map(([name]) => `ran more often than it is listed: ${name}`),
    ...ran.filter((test) => test.outcome !== "passed").map((test) => `${test.outcome}: ${test.name}`),
  ];
}

if (argv[1] === fileURLToPath(import.meta.url)) {
  const load = (file) => read[argv[2]](JSON.parse(readFileSync(file, "utf8")));
  if (argv[3] === "order") {
    console.log(order(load(argv[4])).join(" "));
    exit(0);
  }
  const [listed, ...ran] = argv.slice(3).map(load);
  const found = problems(listed, ran.flat());
  console.log(found.length ? found.join("\n") : `${listed.length} tests listed, each ran once and passed`);
  exit(found.length ? 1 : 0);
}
