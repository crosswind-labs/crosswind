import { parentPort, workerData } from "node:worker_threads";
import { compileTrusted } from "./compiler.mjs";

try {
  parentPort.postMessage({
    result: await compileTrusted(workerData.artifact, workerData.snapshot, workerData.directory),
  });
} catch (error) {
  parentPort.postMessage({ error: String(error?.message ?? error) });
}
