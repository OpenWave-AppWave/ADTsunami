import { parentPort, workerData } from "node:worker_threads";
import "./helvetica";
import type { ShownReport } from "./data";
import { reportPdf } from "./document";

// The entry of `report.mjs`, started by `renderReport`. What it throws reaches the caller as `report_failed`.
void reportPdf(workerData as ShownReport).then((pdf) => parentPort?.postMessage(pdf));
