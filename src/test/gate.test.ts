import { spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// scripts/gate.sh itself, in a repository of its own, with stand-ins for Docker, pnpm and the browsers' network. `DO` says
// what goes wrong, `STATE` holds what Docker "has". Each way to a false green, or to something left behind, that was found.
const root = mkdtempSync(join(tmpdir(), "gate-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const DOCKER = `#!/usr/bin/env bash
case "$1 $2 $*" in
  "info "*) echo /;;
  "build "*) [ "$DO" != slow ] || sleep 60; cp src/app.txt "$STATE/built"; echo sha256:made >"$3"; touch "$STATE/image";;
  "compose up"*) touch "$STATE/$COMPOSE_PROJECT_NAME";;
  "compose ps"*) [ "$DO" != no-containers ] || exit 1; echo web worker;;
  "inspect "*) echo sha256:made; [ "$DO" = other-image ] && echo sha256:other || echo sha256:made;;
  "container ls"*) for p in $(ls "$STATE" | grep "^adtgate-"); do echo "$p $p"; done; echo "other mailocean";;
  "ps -a "*) ls "$STATE" | grep "^adtgate-" | sed "s/^/container /";;
  "container rm"*) [ "$DO" != stuck ] || exit 1; [ "$DO" != stays ] || exit 0; shift 3; for p; do rm -f "$STATE/$p"; done;;
  "images adtgate-app"*) [ ! -e "$STATE/image" ] || echo image adtgate-app:x;;
  "images -q"*) [ ! -e "$STATE/image" ] || echo made;;
  "image rm"*) rm -f "$STATE/image";;
esac
exit 0
`;
const PNPM = `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require("node:fs");
const { execSync } = require("node:child_process");
const [args, DO, part] = [process.argv.slice(2).join(" "), process.env.DO, process.env.E2E_PART];
const to = (name) => new RegExp("--" + name + "=(\\\\S+)").exec(args)[1];
const file = process.cwd() + "/src/a.test.ts";
const vitest = (...statuses) => writeFileSync(to("outputFile.json"), JSON.stringify({ testResults: [{ name: file, startTime: 1, assertionResults: statuses.map((status, i) => ({ ancestorTitles: [], title: "t" + i, status })) }] }));
const spec = (n, results) => ({ title: "s" + n + ".spec.ts", file: "s" + n + ".spec.ts", specs: [{ title: "works", tests: [{ projectName: "p", status: results[0]?.status === "passed" ? "expected" : "skipped", results }] }] });
if (args.startsWith("test:db")) vitest("passed", DO === "database-skip" ? "skipped" : "passed");
else if (args.startsWith("test:e2e")) {
  if (DO === "hang" && part === "3") execSync("sleep 60");
  const bad = DO === "part-" + part;
  writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites: DO === "missing" && part === "2" ? [] : [spec(part, [{ status: bad ? "failed" : "passed", startTime: "2026-12-26T09:00:00Z" }])] }));
  mkdirSync("e2e/results/part-" + part, { recursive: true });
  if (bad) console.log("\\n  1) s" + part + " is broken\\n\\n  1 failed\\n  0 passed (1s)");
  process.exit(bad ? 1 : 0);
} else if (args.startsWith("test ")) {
  if (DO === "tree") writeFileSync(process.env.GATE_TREE + "/src/app.txt", "another");
  if (DO === "tree-and-back") writeFileSync(process.env.GATE_TREE + "/src/app.txt", "another"), setTimeout(() => writeFileSync(process.env.GATE_TREE + "/src/app.txt", "commit"), 300);
  vitest("passed", DO === "unit-skip" ? "skipped" : "passed");
} else if (args.includes("vitest list")) writeFileSync(to("json"), JSON.stringify([0, 1].map((i) => ({ file, name: "t" + i }))));
else if (args.includes("playwright test")) console.log(JSON.stringify({ suites: [0, 1, 2, 3, 4].map((n) => spec(n, [])) }));
else if (args === "lint" && DO === "lint") process.exit(1);
`;

function repository(name: string) {
  const at = join(root, name);
  const tree = join(at, "tree");
  for (const dir of ["tree/scripts", "tree/src", "tree/e2e", "bin", "state", "logs"]) mkdirSync(join(at, dir), { recursive: true });
  cpSync("scripts/gate-check.mjs", join(tree, "scripts/gate-check.mjs"));
  // The real script, only with no needs of the machine and a quicker look.
  const script = readFileSync("scripts/gate.sh", "utf8");
  const own = script.replace(/^NEEDS_MEMORY=.*$/m, "NEEDS_MEMORY=0 NEEDS_DOCKER=0 NEEDS_HERE=0").replace(/^LOOK=.*$/m, "LOOK=${EYES:-0.2}").replace(/^LIMIT_MINUTES=.*$/m, "LIMIT_MINUTES=${LIMIT:-45}");
  writeFileSync(join(tree, "scripts/gate.sh"), own);
  writeFileSync(join(tree, "scripts/own-network.mjs"), `import { spawnSync } from "node:child_process"; const [, , , file, ...args] = process.argv; process.exit(spawnSync(file, args, { stdio: "inherit" }).status);`);
  writeFileSync(join(tree, "src/app.txt"), "commit");
  writeFileSync(join(at, "bin/docker"), DOCKER);
  writeFileSync(join(at, "bin/pnpm"), PNPM);
  for (const file of ["tree/scripts/gate.sh", "bin/docker", "bin/pnpm"]) chmodSync(join(at, file), 0o755);
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: tree, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "all");
  // The gate runs this test too: nothing of the outer one gets in.
  const env = { ...process.env, GATE_COMMIT: undefined, GATE_TREE: undefined, GATE_WORK: undefined, LOGS: undefined, PATH: `${join(at, "bin")}:${process.env.PATH}`, STATE: join(at, "state"), GATE_LOCK: join(at, "lock"), TMPDIR: join(at, "logs"), DO: "" };
  /** What Docker still has, and whether the checkout is still there. */
  const left = () => [...readdirSync(join(at, "state")).filter((f) => f !== "built"), ...(existsSync(join(at, ".adtgate")) ? ["checkout"] : [])];
  const start = (given: Record<string, string>, ...args: string[]) => {
    const child = spawn(join(tree, "scripts/gate.sh"), args, { cwd: tree, env: { ...env, ...given }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (text) => (out += text));
    child.stderr.on("data", (text) => (out += text));
    const ended = new Promise<{ code: number | null; out: string }>((done) => child.on("close", (code) => done({ code, out })));
    return { child, ended, out: () => out };
  };
  return { at, tree, git, left, start, commit: git("rev-parse", "HEAD").stdout.trim() };
}
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((later) => setTimeout(later, 50));
  expect(what()).toBe(true);
};

describe.runIf(process.platform === "linux").concurrent("scripts/gate.sh", { timeout: 60_000 }, () => {
  it("ends green on the commit, and leaves only its logs", async ({ expect }) => {
    const repo = repository("green");
    // Left by a gate the machine went down with.
    for (const file of ["adtgate-3", "image"]) writeFileSync(join(repo.at, "state", file), "");
    const { code, out } = await repo.start({}).ended;
    expect(out.trimEnd().split("\n").at(-1), out).toBe(`GREEN ${repo.commit}`);
    expect([code, repo.left()]).toEqual([0, []]);
  });

  it.for([
    ["unit-skip", "skipped: src/a.test.ts › t1"],
    ["database-skip", "skipped: src/a.test.ts › t1"],
    ["lint", "RED: lint"],
    ["part-0", "s0 is broken"],
    ["part-3", "s3 is broken"],
    ["missing", "did not run: p › s2.spec.ts › works"],
    ["no-containers", "RED: part-1"],
    ["other-image", "RED: part-1"],
    ["tree", "RED: the tree is not exactly"],
    ["stuck", "RED: still there: container adtgate-0"],
    ["stays", "RED: still there: container adtgate-0 container adtgate-1"],
  ])("%s is red, and says so", async ([what, says], { expect }) => {
    const repo = repository(what);
    const { code, out } = await repo.start({ DO: what }).ended;
    expect(out).toContain(says);
    expect(out).not.toMatch(/^GREEN/m);
    expect(code).not.toBe(0);
    if (!what.startsWith("st")) expect(repo.left()).toEqual([]);
    const [logs] = readdirSync(join(repo.at, "logs"));
    if (what === "part-3") expect(existsSync(join(repo.at, "logs", logs, "results/part-3"))).toBe(true);
  });

  it("builds the commit, whatever happens to the tree meanwhile", async ({ expect }) => {
    const repo = repository("tree-and-back");
    // Too quick for the watch, which looks only at the start here.
    const { out } = await repo.start({ DO: "tree-and-back", EYES: "30" }).ended;
    expect(out).toContain(`GREEN ${repo.commit}`);
    expect(readFileSync(join(repo.at, "state/built"), "utf8")).toBe("commit");
  });

  it("does not take a tree Git cannot read for a clean one", async ({ expect }) => {
    const repo = repository("index");
    writeFileSync(join(repo.tree, "src/app.txt"), "another");
    writeFileSync(join(repo.tree, ".git/index"), "broken");
    const { code, out } = await repo.start({}).ended;
    expect([code, /RED: the tree is not exactly/.test(out)]).toEqual([1, true]);
  });

  it("ends red when the time is over", async ({ expect }) => {
    const repo = repository("hang");
    const { code, out } = await repo.start({ DO: "hang", LIMIT: "0" }).ended;
    expect([code, out.includes("RED: not done after"), repo.left()]).toEqual([1, true, []]);
  });

  it("cleans up after a kill, holding the lock until then, also when its files or its logs are gone", async ({ expect }) => {
    const repo = repository("kill");
    const run = repo.start({ DO: "hang" });
    await until(() => existsSync(join(repo.at, "state/adtgate-4")));
    rmSync(join(repo.at, "logs"), { recursive: true });
    rmSync(join(repo.at, ".adtgate/checkout"), { recursive: true });
    run.child.kill("SIGKILL");
    // Free only once the cleaner has gone.
    expect(spawnSync("flock", [join(repo.at, "lock"), "true"]).status).toBe(0);
    expect(repo.left()).toEqual([]);
  });

  it("is red when its cleaner was killed, and cleans up itself", async ({ expect }) => {
    const repo = repository("cleaner");
    const run = repo.start({ DO: "hang" });
    await until(() => existsSync(join(repo.at, "state/adtgate-4")));
    const cleaner = spawnSync("pgrep", ["-f", `${repo.at}/.adtgate/checkout/scripts/gate.sh --clean-up-after`], { encoding: "utf8" }).stdout.trim().split("\n")[0];
    process.kill(Number(cleaner), "SIGKILL");
    run.child.kill("SIGTERM");
    const { code, out } = await run.ended;
    expect([code === 0, /^GREEN/m.test(out), repo.left()]).toEqual([false, false, []]);
  });
});
