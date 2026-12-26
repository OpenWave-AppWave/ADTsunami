import { chmodSync, existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { judgedFile, runMedia, toolFailure } from "./media-files";

const dir = mkdtempSync(join(tmpdir(), "media-tools-"));
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What `judgedFile` says of an ffprobe that does `script`. */
async function judged(script: string | null, timeout = 5000) {
  rmSync(join(dir, "ffprobe"), { force: true });
  if (script !== null) {
    writeFileSync(join(dir, "ffprobe"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, "ffprobe"), 0o755);
  }
  // Nothing on the path but the shell and, with a script, this ffprobe.
  const shell = join(dir, "sh");
  if (!existsSync(shell)) symlinkSync("/bin/sh", shell);
  vi.stubEnv("PATH", dir);
  return judgedFile(await runMedia("ffprobe", [], { timeout }).then(() => expect.unreachable(), (error) => error));
}

it("blames the file only when the tool ended by itself and refused it", async () => {
  expect(await judged("echo 'x: Invalid data found when processing input' >&2; exit 1")).toBe(true);
  // ffmpeg ends with the last byte of its own error code.
  expect(await judged("echo 'Error opening input files: Invalid data found' >&2; exit 183")).toBe(true);

  expect(await judged("kill -9 $$")).toBe(false);
  expect(await judged("while :; do :; done", 200)).toBe(false);
  expect(await judged("exit 127")).toBe(false);
  expect(await judged(null)).toBe(false);
  for (const said of ["Cannot allocate memory", "Out of memory", "malloc of size 8294400 failed", "get_buffer() failed", "No space left on device", "Input/output error", "I/O error", "No such file or directory", "Exiting normally, received signal 15."])
    expect(await judged(`echo 'x: ${said}' >&2; exit 1`), said).toBe(false);
});

it("gives a tool the path to it and nothing else of our environment", async () => {
  writeFileSync(join(dir, "ffprobe"), "#!/bin/sh\nexport -p\n");
  chmodSync(join(dir, "ffprobe"), 0o755);
  vi.stubEnv("PATH", dir);
  vi.stubEnv("MEDIA_TEST_VALUE", "ours");
  const { stdout } = await runMedia("ffprobe", [], { timeout: 5000 });
  // The shell adds a few of its own.
  expect([...String(stdout).matchAll(/^export (\w+)/gm)].map((m) => m[1]).filter((name) => !["PWD", "OLDPWD", "SHLVL", "_"].includes(name))).toEqual(["PATH"]);
});

it("names for the log the tool that failed and how, never what it said", async () => {
  writeFileSync(join(dir, "ffmpeg"), "#!/bin/sh\necho 'title: Anna Testowa' >&2; [ \"$1\" = kill ] && kill -9 $$; exit 228\n");
  chmodSync(join(dir, "ffmpeg"), 0o755);
  vi.stubEnv("PATH", dir);
  const failure = (arg: string) => runMedia("ffmpeg", [arg], { timeout: 5000 }).then(() => expect.unreachable(), toolFailure);
  expect([await failure("x"), await failure("kill"), toolFailure(new Error("x")), toolFailure(null)]).toEqual(["ffmpeg, exit 228", "ffmpeg, ended by SIGKILL", null, null]);
});
