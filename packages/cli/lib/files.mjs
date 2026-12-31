import { randomUUID } from "node:crypto";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";

export class LocalError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const unique = (values) => [...new Set(values)].sort();
export const lines = (values) => (values.length ? values.join("\n") + "\n" : "");

export async function readJson(file, limit = 4 * 1024 * 1024) {
  const info = await stat(file);
  if (!info.isFile() || info.size > limit)
    throw new LocalError(
      "CW_INVALID_INPUT",
      `Expected a regular JSON file up to ${limit} bytes at ${file}.`,
    );
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new LocalError("CW_INVALID_JSON", `Invalid JSON in ${file}.`);
    throw error;
  }
}

// Resolve existing parents before creating folders. A symlink in a build path
// must never redirect generated files into a different project.
export async function destination(root, path) {
  const base = await realpath(root);
  const target = resolve(base, path);
  function inside(name) {
    const rel = relative(base, name);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
      throw new LocalError("CW_OUTPUT_PATH", "Choose an output inside the project directory.");
    }
  }
  inside(target);
  if (target === base) throw new LocalError("CW_OUTPUT_PATH", "Choose a file inside the project.");
  const parent = dirname(target);
  let ancestor = parent;
  while (true) {
    try {
      inside(await realpath(ancestor));
      break;
    } catch (error) {
      if (error.code !== "ENOENT" || ancestor === base) throw error;
      ancestor = dirname(ancestor);
    }
  }
  await mkdir(parent, { recursive: true });
  const actual = await realpath(parent);
  inside(actual);
  const file = join(actual, basename(target));
  try {
    if (!(await lstat(file)).isFile())
      throw new LocalError(
        "CW_OUTPUT_PATH",
        "Choose a regular file as the output. Symlinks are unsupported.",
      );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return file;
}

export async function writeChanged(file, bytes) {
  const next = Buffer.from(bytes);
  try {
    if (next.equals(await readFile(file))) return false;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const temporary = join(dirname(file), `.crosswind-${randomUUID()}.tmp`);
  const stream = await open(temporary, "wx");
  try {
    try {
      await stream.writeFile(next);
    } finally {
      await stream.close();
    }
    await rename(temporary, file);
    return true;
  } finally {
    await rm(temporary, { force: true });
  }
}
