// Runs a command in a network of its own, where only the given ports of this machine's loopback exist:
//   node scripts/own-network.mjs 13011,13012 pnpm test:e2e
// Chromium drops whatever it is loading (ERR_NETWORK_CHANGED) when a network interface comes or goes, and here that is every
// container anybody starts or stops; a page that loses a script so never answers. It also keeps a part's browsers from
// any other stack. Every port goes through a Unix socket, the one thing both networks see. Linux, as root.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, connect } from "node:net";
import { constants, tmpdir } from "node:os";
import { join } from "node:path";
import { argv, execPath, exit } from "node:process";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const INSIDE = "--inside";
const inside = argv[2] === INSIDE;
const [sockets, list, ...command] = inside ? argv.slice(3) : [mkdtempSync(join(tmpdir(), "own-network-")), ...argv.slice(2)];

if (inside) {
  const ip = (line) => execFileSync("ip", line.split(" "));
  ip("link set lo up");
  // With the loopback alone the browser takes itself for offline (`navigator.onLine`).
  ip("link add online type dummy");
  ip("address add 10.255.255.1/32 dev online");
  ip("link set online up");
}
await Promise.all(
  list.split(",").map((port) => {
    const [loopback, socket] = [{ port: Number(port), host: "127.0.0.1" }, { path: join(sockets, port) }];
    const [from, to] = inside ? [loopback, socket] : [socket, loopback];
    const server = createServer({ allowHalfOpen: true }, (near) => {
      const far = connect({ ...to, allowHalfOpen: true });
      // An aborted request is no error here: each side only learns that the other has gone.
      pipeline(near, far, () => {});
      pipeline(far, near, () => {});
    });
    return new Promise((ready, failed) => server.on("error", failed).listen(from, ready));
  }),
);
const [file, ...args] = inside ? command : ["unshare", "--net", execPath, fileURLToPath(import.meta.url), INSIDE, sockets, list, ...command];
const child = spawn(file, args, { stdio: "inherit" });
const end = (code) => {
  if (!inside) rmSync(sockets, { recursive: true, force: true });
  exit(code);
};
child.on("error", (error) => {
  console.error(error.message);
  end(127);
});
child.on("exit", (code, signal) => end(code ?? 128 + constants.signals[signal]));
