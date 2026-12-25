import { existsSync } from "node:fs";
import { join } from "node:path";
import { type ReportData, shownIn } from "./data";

/** `report_too_long`: more pages than `MAX_PAGES`; `report_timeout`: stopped after `timeoutMs`. */
export class ReportError extends Error {
  constructor(
    readonly code: "report_invalid" | "report_too_long" | "report_timeout" | "report_failed",
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

// Turbopack follows an imported `Worker` whatever comment it carries, and takes the whole project into the web server's build.
const { Worker } = process.getBuiltinModule("node:worker_threads");

const TIMEOUT_MS = 60_000;
const MAX_HEAP_MB = 768;

/** The bundle of `pnpm build:server`: beside the servers in the image, in `dist/` in a checkout. */
function bundle() {
  const path = ["report.mjs", "dist/report.mjs"].map((file) => join(/* turbopackIgnore: true */ process.cwd(), file)).find((file) => existsSync(file));
  if (!path) throw new ReportError("report_failed", { cause: new Error("report.mjs is missing: run pnpm build:server") });
  return path;
}

/**
 * The report as an A4 PDF. Drawing it is long synchronous work on names from outside, so it runs in a thread of its own:
 * the time limit really ends it, its memory is capped, and it sees none of our environment.
 */
export async function renderReport(data: ReportData, { timeoutMs = TIMEOUT_MS, thread = bundle() } = {}): Promise<Buffer> {
  let shown;
  try {
    shown = shownIn(data);
  } catch (cause) {
    throw new ReportError("report_invalid", { cause });
  }
  const worker = new Worker(thread, { workerData: shown, env: { NODE_ENV: "production" }, resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB } });
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const timer = setTimeout(() => reject(new ReportError("report_timeout")), timeoutMs);
  worker.once("message", (answer: Uint8Array | "report_too_long") => (typeof answer === "string" ? reject(new ReportError(answer)) : resolve(Buffer.from(answer.buffer, answer.byteOffset, answer.byteLength))));
  worker.once("error", (cause) => reject(new ReportError("report_failed", { cause })));
  worker.once("exit", () => reject(new ReportError("report_failed")));
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}
