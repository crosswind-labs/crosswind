import { access } from "node:fs/promises";
import { join, dirname } from "node:path";
import { LocalError } from "./files.mjs";
import { launch } from "./watch.mjs";

// Retain the old positional workspace commands until their callers migrate.
export async function legacy(command, args, signal) {
  let cwd = process.cwd();
  for (let i = 0; i < 12; i++) {
    const scripts = join(cwd, "bin/crosswind");
    try {
      await access(join(scripts, "dev.mjs"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (cwd === dirname(cwd)) break;
      cwd = dirname(cwd);
      continue;
    }
    const script = command === "release" ? "worker" : command;
    const params = command === "release" ? [args[0], "--once", ...args.slice(1)] : args;
    return launch([process.execPath, join(scripts, script + ".mjs"), ...params], cwd, signal);
  }
  throw new LocalError(
    "CW_WORKSPACE_REQUIRED",
    "Positional dev, release and preview commands need a workspace that contains bin/crosswind. Use crosswind dev -- <command> in a configured app.",
  );
}
