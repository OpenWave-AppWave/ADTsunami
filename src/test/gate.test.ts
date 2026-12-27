import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

// scripts/gate.sh itself, in a repository of its own, with stand-ins for Docker, pnpm and the browsers' network. `DO` says
// what goes wrong, `STATE` holds what Docker "has". Each way to a false green, or to something left behind, that was found.
const root = mkdtempSync(join(tmpdir(), "gate-"));
const started = new Set<{ child: ChildProcess; ended: Promise<unknown> }>();
afterAll(async () => {
  // A test that failed may leave its gate: it ends, with its clean-up, before its stand-ins go.
  for (const { child } of started) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  await Promise.all([...started].map(({ ended }) => ended));
  rmSync(root, { recursive: true, force: true });
}, 60_000);

const DOCKER = `#!/usr/bin/env bash
has() { ls "$STATE" | sed -n "s/^$1-adtgate-/adtgate-/p"; }
case "$*" in
  "info "*) echo /;;
  "build "*) ls "$STATE" >"$STATE/../seen"; cp src/app.txt "$STATE/../built"; echo sha256:made >"$3"; touch "$STATE/image";;
  "compose up"*) for kind in container volume network; do touch "$STATE/$kind-$COMPOSE_PROJECT_NAME"; done;;
  "compose ps"*) [ "$DO" != no-containers ] || exit 1; echo web worker;;
  "inspect "*) echo sha256:made; [ "$DO" = other-image ] && echo sha256:other || echo sha256:made;;
  "container ls"* | "volume ls --filter label"* | "network ls --filter label"*) for p in $(has "$1"); do echo "$p $p"; done; echo "other mailocean";;
  "container rm"* | "volume rm"* | "network rm"*)
    if [ "$DO" = slow-clean ] && [[ $* = *adtgate-4* ]] && mkdir "$STATE/../slept" 2>/dev/null; then sleep 20; fi
    [ "$DO" != stuck ] || exit 1; [ "$DO" != stays ] || exit 0
    kind=$1; shift 2; for p; do rm -f "$STATE/$kind-$p"; done;;
  "ps -a "*) has container | sed "s/^/container /";;
  "volume ls"* | "network ls"*) has "$1" | sed "s/^/$1 /";;
  "images adtgate-app"*) [ ! -e "$STATE/image" ] || echo adtgate-app:x;;
  "buildx "*)
    # With what is still there then: an image keeps its part of the cache.
    { ls "$STATE"; echo "$*"; [ ! -e /proc/$$/fd/9 ] || echo "with the lock"; } >>"$STATE/../pruned"
    [ "$DO" != prune-fails ] || exit 1; if [ "$DO" = prune-hangs ]; then trap '' TERM; sleep 40; fi;;
  "image rm"*) [ "$3" != adtgate-app:x ] || rm -f "$STATE/image";;
esac
exit 0
`;
const PNPM = `#!/usr/bin/env node
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { execSync } = require("node:child_process");
const [args, DO, part] = [process.argv.slice(2).join(" "), process.env.DO, process.env.E2E_PART];
const to = (name) => new RegExp("--" + name + "=(\\\\S+)").exec(args)[1];
const file = process.cwd() + "/src/a.test.ts";
const vitest = (...statuses) => writeFileSync(to("outputFile.json"), JSON.stringify({ testResults: [{ name: file, startTime: 1, assertionResults: statuses.map((status, i) => ({ ancestorTitles: [], title: "t" + i, status })) }] }));
const spec = (n, results) => ({ title: "s" + n + ".spec.ts", file: "s" + n + ".spec.ts", specs: [{ title: "works", tests: [{ projectName: "p", status: results[0]?.status === "passed" ? "expected" : "skipped", results }] }] });
const tree = (text) => writeFileSync(process.env.GATE_TREE + "/src/app.txt", text);
// As in Vitest a file with \`.only\` passes unless it is refused, and the database tests want a .env, here an empty one.
if (/^test(:db)? /.test(args) && !args.includes("--allowOnly=false")) process.exit(1);
if (args.startsWith("test:db") && readFileSync(".env", "utf8") !== "") process.exit(1);
if (args.startsWith("install") && DO === "install-hangs") execSync("sleep 60");
if (args.startsWith("test:db")) vitest("passed", DO === "database-skip" ? "skipped" : "passed");
else if (args.startsWith("test:e2e")) {
  if ((DO === "hang" || DO === "tree-watched") && part === "3") {
    writeFileSync(process.env.STATE + "/../hangs", "");
    execSync("sleep 60");
  }
  const bad = DO === "part-" + part;
  writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites: DO === "missing" && part === "2" ? [] : [spec(part, [{ status: bad ? "failed" : "passed", startTime: "2026-12-26T09:00:00Z" }])] }));
  mkdirSync("e2e/results/part-" + part + "/s" + part + "-works", { recursive: true });
  mkdirSync("e2e/results/part-" + part + "/.playwright-artifacts-0", { recursive: true });
  if (bad && args.includes("--trace=retain-on-failure")) writeFileSync("e2e/results/part-" + part + "/s" + part + "-works/trace.zip", "seen");
  if (bad) console.log("\\n  1) s" + part + " is broken\\n\\n  1 failed\\n  0 passed (1s)");
  process.exit(bad || (DO === "part-exit" && part === "4") ? 1 : 0);
} else if (args.startsWith("test ")) {
  if (DO.startsWith("tree")) tree("another");
  if (DO === "tree-and-back") setTimeout(() => tree("commit"), 300);
  vitest("passed", DO === "unit-skip" ? "skipped" : "passed");
} else if (args.includes("vitest list")) writeFileSync(to("json"), JSON.stringify([0, 1].map((i) => ({ file, name: "t" + i }))));
else if (args.includes("playwright test")) console.log(JSON.stringify({ suites: [0, 1, 2, 3, 4].map((n) => spec(n, [])) }));
else if (args === "lint" && DO === "lint") process.exit(1);
// Red although its report is green.
if (DO === "unit-exit" && args.startsWith("test ")) process.exitCode = 1;
if (DO === "database-exit" && args.startsWith("test:db")) process.exitCode = 1;
`;

function repository(name: string) {
  const at = join(root, name);
  const tree = join(at, "tree");
  for (const dir of ["tree/scripts", "tree/src", "tree/e2e", "bin", "state", "logs"]) mkdirSync(join(at, dir), { recursive: true });
  cpSync("scripts/gate-check.mjs", join(tree, "scripts/gate-check.mjs"));
  // The real script, only with no needs of the machine and a quicker look.
  const script = readFileSync("scripts/gate.sh", "utf8");
  const own = script.replace(/^NEEDS_MEMORY=.*$/m, "NEEDS_MEMORY=0 NEEDS_DOCKER=0 NEEDS_HERE=0").replace(/^LOOK=.*$/m, "LOOK=${EYES:-0.2}").replace(/^GRACE=.*$/m, "GRACE=0.2").replace(/^TELL=.*$/m, "TELL=0.5").replace(/ CACHE_LIMIT=.*$/m, " CACHE_LIMIT=1").replace(/^LIMIT_MINUTES=.*$/m, "LIMIT_MINUTES=${LIMIT:-45}").replace(/^CLEAN_LIMIT=.*$/m, "CLEAN_LIMIT=${CLEAN:-300}");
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
  // The gate runs this test too: nothing of the outer one gets in. Nor does anything here reach the machine's Docker, even
  // when a gate outlives a test that failed.
  const env = { ...process.env, GATE_COMMIT: undefined, GATE_TREE: undefined, GATE_WORK: undefined, LOGS: undefined, DOCKER_HOST: "unix:///nonexistent", PATH: `${join(at, "bin")}:${process.env.PATH}`, STATE: join(at, "state"), GATE_LOCK: join(at, "lock"), TMPDIR: join(at, "logs"), DO: "" };
  /** What Docker still has, and whether the checkout is still there. */
  const left = () => [...readdirSync(join(at, "state")), ...(existsSync(join(at, ".adtgate")) ? ["checkout"] : [])];
  const start = (given: Record<string, string>, ...args: string[]) => {
    const child = spawn(join(tree, "scripts/gate.sh"), args, { cwd: tree, env: { ...env, ...given }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (text) => (out += text));
    child.stderr.on("data", (text) => (out += text));
    const ended = new Promise<{ code: number | null; out: string }>((done) => child.on("close", (code) => done({ code, out })));
    started.add({ child, ended });
    return { child, ended };
  };
  return { at, tree, git, left, start, commit: git("rev-parse", "HEAD").stdout.trim() };
}
const PRUNED = "buildx --builder default prune -f --max-used-space 3GB\n";
const until = async (what: () => boolean) => {
  const began = performance.now();
  for (let i = 0; i < 400 && !what(); i++) await new Promise((later) => setTimeout(later, 50));
  expect(what(), `waited for it for ${Math.round(performance.now() - began)} ms`).toBe(true);
};

describe.runIf(process.platform === "linux").concurrent("scripts/gate.sh", { timeout: 60_000 }, () => {
  // Some of these wait or measure: one that is red once on a busy machine says which it was and how long it took.
  beforeEach(({ task, onTestFailed }) => {
    const began = performance.now();
    onTestFailed(() => console.error(`red after ${Math.round(performance.now() - began)} ms, load ${loadavg()[0].toFixed(1)}: ${task.name}`));
  });

  it("ends green on the commit, and leaves only its logs", async ({ expect }) => {
    const repo = repository("green");
    // Left by a gate the machine went down with.
    for (const file of ["container-adtgate-3", "volume-adtgate-3", "network-adtgate-3", "image"]) writeFileSync(join(repo.at, "state", file), "");
    const { code, out } = await repo.start({}).ended;
    expect(out.trimEnd().split("\n").at(-1), out).toBe(`GREEN ${repo.commit}`);
    expect([code, repo.left()]).toEqual([0, []]);
    expect(readFileSync(join(repo.at, "seen"), "utf8")).not.toContain("adtgate-3");
    expect(out).not.toContain("show-trace");
    expect(readFileSync(join(repo.at, "pruned"), "utf8")).toBe(PRUNED);
  });

  it.for([
    ["unit-skip", "skipped: src/a.test.ts › t1"],
    ["database-skip", "skipped: src/a.test.ts › t1"],
    ["lint", "RED: lint"],
    ["part-0", "s0 is broken"],
    ["part-3", "s3 is broken"],
    ["missing", "did not run: p › s2.spec.ts › works"],
    ["unit-exit", "RED: unit"],
    ["database-exit", "RED: database"],
    ["part-exit", "RED: part-4"],
    ["no-containers", "RED: part-1"],
    ["other-image", "RED: part-1"],
    ["stuck", "RED: still there: container adtgate-0"],
    ["stays", "RED: still there: container adtgate-0 container adtgate-1"],
  ])("%s is red, and says so", async ([what, says], { expect }) => {
    const repo = repository(what);
    const { code, out } = await repo.start({ DO: what }).ended;
    expect(out).toContain(says);
    expect(out).not.toMatch(/^GREEN/m);
    expect(code).not.toBe(0);
    if (!what.startsWith("st")) expect(repo.left()).toEqual([]);
    expect(readFileSync(join(repo.at, "pruned"), "utf8")).toContain(PRUNED);
    if (!what.startsWith("part-") || what === "part-exit") return;
    const trace = /to open one: npx playwright show-trace (\S+)$/m.exec(out)?.[1] ?? "";
    expect(readFileSync(trace, "utf8")).toBe("seen");
    expect(trace).toContain(`/results/${what}/`);
  });

  it("keeps what red browsers saw in the last two red runs, without Playwright's working files", async ({ expect }) => {
    const repo = repository("results");
    const results = (run: string) => join(repo.at, "logs", run, "results");
    const [oldest, older] = ["adtgate-1201-0900-aaaaaaaa-aaa", "adtgate-1202-0900-bbbbbbbb-bbb"];
    [oldest, older].forEach((run, i) => {
      mkdirSync(results(run), { recursive: true });
      utimesSync(results(run), i + 1, i + 1);
    });
    await repo.start({ DO: "part-3" }).ended;
    const [own] = readdirSync(join(repo.at, "logs")).filter((run) => run !== oldest && run !== older);
    expect(readdirSync(join(results(own), "part-3"))).toEqual(["s3-works"]);
    expect([oldest, older].map((run) => [existsSync(join(repo.at, "logs", run)), existsSync(results(run))])).toEqual([[true, false], [true, true]]);
  });

  it.for(["prune-fails", "prune-hangs"])("stays green, and lets go of the lock, whatever comes of the build cache (%s)", async (what, { expect }) => {
    const repo = repository(what);
    const began = Date.now();
    const { code, out } = await repo.start({ DO: what }).ended;
    expect([code, out.includes(`GREEN ${repo.commit}`), readFileSync(join(repo.at, "pruned"), "utf8")]).toEqual([0, true, PRUNED]);
    expect(spawnSync("flock", ["-n", join(repo.at, "lock"), "true"]).status).toBe(0);
    expect(Date.now() - began).toBeLessThan(20_000);
  });

  it.for([
    // The watch looks only at the start here, so the last look has to see it; then the watch has to end what hangs.
    ["tree", { EYES: "30" }],
    ["tree-watched", {}],
  ] as const)("a tree that changed is red (%s)", async ([what, given], { expect }) => {
    const repo = repository(what);
    const { code, out } = await repo.start({ DO: what, ...given }).ended;
    expect([code, out.includes("RED: the tree is not exactly"), /^GREEN/m.test(out), repo.left()]).toEqual([1, true, false, []]);
  });

  it("builds the commit, whatever happens to the tree meanwhile", async ({ expect }) => {
    const repo = repository("tree-and-back");
    // Too quick for the watch, which looks only at the start here.
    const { out } = await repo.start({ DO: "tree-and-back", EYES: "30" }).ended;
    expect(out).toContain(`GREEN ${repo.commit}`);
    expect(readFileSync(join(repo.at, "built"), "utf8")).toBe("commit");
  });

  it("does not take a tree Git cannot read for a clean one", async ({ expect }) => {
    const repo = repository("index");
    writeFileSync(join(repo.tree, "src/app.txt"), "another");
    writeFileSync(join(repo.tree, ".git/index"), "broken");
    const { code, out } = await repo.start({}).ended;
    expect([code, /RED: the tree is not exactly/.test(out)]).toEqual([1, true]);
  });

  it("ends red when the time is over, also while the packages are installed", async ({ expect }) => {
    const repo = repository("install-hangs");
    const { code, out } = await repo.start({ DO: "install-hangs", LIMIT: "0" }).ended;
    expect([code, out.includes("RED: not done after"), repo.left()]).toEqual([1, true, []]);
  });

  it("does the clean-up itself when the cleaner takes too long, and is red", async ({ expect }) => {
    const repo = repository("slow-clean");
    const { code, out } = await repo.start({ DO: "slow-clean", CLEAN: "2" }).ended;
    expect([code, /^GREEN/m.test(out), repo.left()]).toEqual([1, false, []]);
  });

  it.for([
    ["the process that took it", (lock: string) => ["flock", [lock, "sleep", "2.5"]] as const, /flock \S+ sleep 2\.5/],
    // `flock 9` takes it for the shell and is gone at once.
    ["whoever still has it open", (lock: string) => ["bash", ["-c", `exec 9>"${lock}"; flock 9; sleep 2.5; :`]] as const, /process \d+, bash -c exec 9>.*\n?.*sleep 2\.5/],
  ] as const)("says again and again who holds the lock it waits for: %s", async ([what, hold, shown], { expect }) => {
    const repo = repository(what.replaceAll(" ", "-"));
    const lock = join(repo.at, "lock");
    const [file, args] = hold(lock);
    const holder = spawn(file, args, { stdio: "ignore" });
    await until(() => spawnSync("flock", ["-n", lock, "true"]).status === 1);
    const { code, out } = await repo.start({}).ended;
    const told = out.split("\n").filter((line) => line.startsWith(`waiting for ${lock}`));
    expect(told.length).toBeGreaterThan(1);
    for (const line of told.slice(0, 2)) expect(line).toMatch(shown);
    expect(told[0]).toContain(`process ${holder.pid},`);
    // Nobody else: neither this gate, which has the file open too, nor a process that has gone.
    const named = out.slice(0, out.indexOf(repo.commit)).match(/process \d+, .*/g) ?? [];
    for (const one of named) expect(one).toMatch(/sleep 2\.5/);
    expect([code, out.includes(`GREEN ${repo.commit}`)]).toEqual([0, true]);
  });

  it.for([
    ["one of them", '/usr/bin/find "$@"', (pid?: number) => `held by: process ${pid}, sleep 2.5 `],
    ["all of them", ":", () => "held by: nobody holds it any more"],
  ] as const)("does not name a process that ended while it was looked for: %s", async ([what, find, says], { expect }) => {
    const repo = repository(`gone-${what.replaceAll(" ", "-")}`);
    const lock = join(repo.at, "lock");
    // `find` gives a process that no longer is one: this number is above any that Linux gives.
    writeFileSync(join(repo.at, "bin/find"), `#!/usr/bin/env bash\n${find}\necho /proc/4194305/fd/9\n`);
    chmodSync(join(repo.at, "bin/find"), 0o755);
    const holder = spawn("bash", ["-c", `exec 9>"${lock}"; flock 9; exec sleep 2.5`], { stdio: "ignore" });
    await until(() => spawnSync("flock", ["-n", lock, "true"]).status === 1);
    const { code, out } = await repo.start({}).ended;
    const told = out.split("\n").filter((line) => /held by:|^process /.test(line));
    expect(told[0]).toContain(says(holder.pid));
    // The last look may come right after the holder's end.
    expect(told.filter((line) => !line.includes(says(holder.pid)) && !line.endsWith("held by: nobody holds it any more"))).toEqual([]);
    expect(code).toBe(0);
  });

  it("takes no word of the environment for its second half", async ({ expect }) => {
    const repo = repository("environment");
    writeFileSync(join(repo.tree, ".env"), "SECRET=1");
    const { code } = await repo.start({ GATE_COMMIT: repo.commit, GATE_TREE: repo.tree, GATE_WORK: repo.at }).ended;
    const second = await repo.start({ GATE_COMMIT: repo.commit, GATE_TREE: repo.tree, GATE_WORK: repo.at }, "--in-checkout").ended;
    // The .env is a file the tree of this repository does not ignore: red, and it still holds what it held.
    expect([code, second.code, readFileSync(join(repo.tree, ".env"), "utf8")]).toEqual([1, 2, "SECRET=1"]);
  });

  it("cleans up after a kill, holding the lock until then, also when its files or its logs are gone", async ({ expect }) => {
    const repo = repository("kill");
    const run = repo.start({ DO: "hang" });
    await until(() => existsSync(join(repo.at, "hangs")));
    rmSync(join(repo.at, "logs"), { recursive: true });
    rmSync(join(repo.at, ".adtgate/checkout"), { recursive: true });
    run.child.kill("SIGKILL");
    // Free only once the cleaner has gone.
    expect(spawnSync("flock", [join(repo.at, "lock"), "true"]).status).toBe(0);
    expect(repo.left()).toEqual([]);
    expect(spawnSync("pgrep", ["-f", `${repo.at}/bin/pnpm`]).status, "a job outlived the gate").toBe(1);
  });

  it("is red when its cleaner was killed, and cleans up itself", async ({ expect }) => {
    const repo = repository("cleaner");
    const run = repo.start({ DO: "hang" });
    await until(() => existsSync(join(repo.at, "hangs")));
    const cleaner = spawnSync("pgrep", ["-f", `${repo.at}/.adtgate/checkout/scripts/gate.sh --clean-up-after`], { encoding: "utf8" }).stdout.trim().split("\n")[0];
    process.kill(Number(cleaner), "SIGKILL");
    run.child.kill("SIGTERM");
    const { code, out } = await run.ended;
    expect([code === 0, /^GREEN/m.test(out), repo.left()]).toEqual([false, false, []]);
  });
});
