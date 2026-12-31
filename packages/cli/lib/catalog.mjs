import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { parseCatalog } from "@crosswindcss/protocol";
import { destination, LocalError, unique, writeChanged } from "./files.mjs";

const run = promisify(execFile);

function scanner(root) {
  if (process.env.TAILPACK_BIN) return [process.env.TAILPACK_BIN];
  const require = createRequire(join(root, "package.json"));
  try {
    const file = require.resolve("@crosswindcss/tailpack/package.json");
    return [process.execPath, resolve(dirname(file), require(file).bin.tailpack)];
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    return ["tailpack"];
  }
}

async function scan({ root, mapping }, args, signal) {
  const [file, ...prefix] = scanner(root);
  const temporary = await mkdtemp(await destination(root, ".crosswind/analysis-"));
  try {
    const input = join(temporary, "tailpack.json");
    const directory = resolve(root, mapping.tailpack.root ?? ".");
    const config = { ...mapping.tailpack, root: relative(temporary, directory) || "." };
    await writeFile(input, JSON.stringify(config));
    const result = await run(file, [...prefix, ...args, "--config", input], {
      cwd: root,
      signal,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 60_000,
    }).catch((error) => {
      signal?.throwIfAborted();
      if (error.code === "ENOENT")
        throw new LocalError(
          "CW_TAILPACK_MISSING",
          "Install @crosswindcss/tailpack in this project or set TAILPACK_BIN to the standalone executable.",
        );
      // A negative explain query still carries diagnostic information.
      if (args[0] === "explain" && error.stdout?.startsWith("{")) return error;
      if (args[0] === "explain" && /unrecognized subcommand/i.test(error.stderr))
        throw new LocalError(
          "CW_TAILPACK_VERSION",
          "Install a Tailpack version with the explain command to trace a utility.",
        );
      throw new LocalError(
        "CW_TAILPACK_FAILED",
        error.stderr?.trim().slice(0, 2000) || "Tailpack analysis failed.",
      );
    });
    return JSON.parse(result.stdout);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function analyze(project, signal) {
  const catalog = parseCatalog(await scan(project, ["build", "--strict"], signal));
  await writeChanged(
    await destination(project.root, ".crosswind/catalog.json"),
    JSON.stringify(catalog, null, 2) + "\n",
  );
  return catalog;
}

export function trace(project, candidate, entries, signal) {
  return scan(
    project,
    ["explain", candidate, "--json", ...entries.flatMap((entry) => ["--entry", entry])],
    signal,
  );
}

export function candidates(catalog, entries, explicit) {
  return unique([...explicit, ...entries.flatMap((id) => catalog.entries[id].candidates)]);
}
