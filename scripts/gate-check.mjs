// Whether every test that is listed really ran, once and green: exit codes say nothing of a test nobody started.
// node scripts/gate-check.mjs playwright|vitest <the list> <a report>...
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
      : json.testResults.flatMap((file) => file.assertionResults.map((test) => ({ name: `${relative("", file.name)} › ${[...test.ancestorTitles, test.title].join(" > ")}`, outcome: test.status }))),
};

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
  const [listed, ...ran] = argv.slice(3).map((file) => read[argv[2]](JSON.parse(readFileSync(file, "utf8"))));
  const found = problems(listed, ran.flat());
  console.log(found.length ? found.join("\n") : `${listed.length} tests listed, each ran once and passed`);
  exit(found.length ? 1 : 0);
}
