#!/usr/bin/env node
import { managedCommands, managedMain, managedUsage } from "../lib/managed.mjs";
import { LocalError } from "../lib/files.mjs";
import { managedFailure } from "../lib/managed-errors.mjs";

const usage = `Usage: crosswind <command>

  demo             Try a two-page site with real Tailwind CSS
  init             Review local setup before writing files
  dev              Feed content classes to the app's watcher
  check --compare  Compare selected entries, all entries and full source
  explain          Trace a class or list the styles for --page <id>
  build            Write CSS for a static deployment
  preview          Start the project's renderer with the selected CSS

Use --directory <folder>, --config <file> or --fixture <file> to choose inputs.
Run crosswind <command> --help for options. Start with crosswind demo.

Hosting
  help cloud       Sign-in, connections, publication and operations
  help workspace   Legacy positional dev, release and preview scripts`;

const [command, ...args] = process.argv.slice(2);
const managed = managedCommands.includes(command);
const stop = new AbortController();
const interrupt = () => stop.abort("SIGINT");
const terminate = () => stop.abort("SIGTERM");
if (!managed) {
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
}

async function run() {
  if (managed) return managedMain([command, ...args]);
  if (!command || command === "help" || command === "--help") {
    if (args[0] === "cloud") return console.log(managedUsage);
    if (args[0] === "workspace")
      return console.log(
        "crosswind dev|release|preview <project> requires the original bin/crosswind workspace scripts.",
      );
    console.log(usage);
    return command ? 0 : 1;
  }
  if (["dev", "preview", "release"].includes(command) && args[0] && !args[0].startsWith("-")) {
    const { legacy } = await import("../lib/legacy.mjs");
    return legacy(command, args, stop.signal);
  }
  const { localMain } = await import("../lib/commands.mjs");
  return localMain(command, args, stop.signal);
}

try {
  const status = await run();
  if (typeof status === "number") process.exitCode = status;
} catch (error) {
  if (managed) {
    const failure = managedFailure(error);
    if (args.includes("--json")) console.log(JSON.stringify(failure));
    else console.error([failure.error.code, failure.next].filter(Boolean).join("  "));
    process.exitCode = 1;
  } else if (!stop.signal.aborted) {
    const code = /^[A-Z][A-Z0-9_: .<>/-]{0,200}$/i.test(error?.code ?? "")
      ? error.code
      : "COMMAND_FAILED";
    const details = {
      message: error?.message ?? "Command failed.",
      ...(error instanceof LocalError && error.details ? { details: error.details } : {}),
    };
    if (args.includes("--json"))
      console.log(JSON.stringify({ ok: false, error: { code, ...details } }));
    else console.error(`${code}  ${details.message}`);
    process.exitCode = 1;
  }
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", terminate);
}
