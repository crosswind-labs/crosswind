import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { gzipSync } from "node:zlib";
import postcss from "postcss";
import selectorParser from "postcss-selector-parser";
import { candidates } from "./catalog.mjs";
import { inside, projectFile } from "./config.mjs";
import { destination, lines, LocalError, unique } from "./files.mjs";

function installedCompiler(root) {
  const require = createRequire(join(root, "package.json"));
  let cli, tailwind, directory;
  try {
    directory = dirname(require.resolve("@tailwindcss/cli/package.json"));
    cli = require("@tailwindcss/cli/package.json");
    tailwind = require("tailwindcss/package.json");
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw new LocalError(
      "CW_TAILWIND_MISSING",
      "Install tailwindcss and @tailwindcss/cli at the same v4 version in this project.",
    );
  }
  if (!cli.version.startsWith("4.") || cli.version !== tailwind.version)
    throw new LocalError(
      "CW_TAILWIND_VERSION",
      `Use matching v4 packages. Found tailwindcss ${tailwind.version} and @tailwindcss/cli ${cli.version}.`,
    );
  return { version: cli.version, bin: resolve(directory, cli.bin.tailwindcss) };
}

function reference(from, path) {
  const name = relative(from, path).split(sep).join("/");
  if (/["\\\r\n]/.test(name))
    throw new LocalError("CW_SOURCE_PATH", "Choose source paths without quotes or line breaks.");
  return `@source "${name.startsWith(".") ? name : "./" + name}";`;
}

// Use stdin from the CSS directory so imports, plugins and URLs resolve just
// as they do for the project's own file. Never write to that file at build time.
export async function stylesheet({ root, config }) {
  const file = await projectFile(root, config.css, "CSS entry");
  const directory = dirname(file);
  const css = postcss.parse(await readFile(file, "utf8"), { from: file });
  const retained = [];
  let devSource = false;
  let utilities = false;
  css.walkAtRules((rule) => {
    if (rule.name === "config")
      throw new LocalError(
        "CW_TAILWIND_CONFIG",
        `Remove @config ${rule.params} from ${config.css}. Use Tailwind 4 @theme and @plugin directives and the default ":" separator.`,
      );
    if (rule.name === "source") {
      const source = rule.params.match(/^["']([^"']+)["']$/);
      if (source && resolve(directory, source[1]) === join(root, ".crosswind/dev.txt")) {
        devSource = true;
        rule.remove();
      } else retained.push(rule.params);
      return;
    }
    const imported =
      rule.name === "import" &&
      /^["']tailwindcss(?:\/(?:index|utilities)(?:\.css)?)?["'](?:\s|$)/.test(rule.params);
    if (!imported && !(rule.name === "tailwind" && /^utilities(?:\s|$)/.test(rule.params))) return;
    utilities = true;
    rule.params =
      rule.params.replace(/\s+source\((?:none|"[^"]*"|'[^']*')\)/g, "") + " source(none)";
  });
  if (!utilities)
    throw new LocalError(
      "CW_CSS_ENTRY",
      'Select a CSS entry with a direct @import "tailwindcss" or @tailwind utilities directive.',
    );
  return { text: css.toString(), directory, retained, devSource };
}

function compile(bin, directory, input, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [bin, "-i", "-", "--minify"],
      {
        cwd: directory,
        signal,
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60_000,
      },
      (error, css, stderr) => {
        if (error)
          reject(
            new LocalError(
              "CW_CSS_FAILED",
              stderr.trim().slice(0, 1500) || "The project Tailwind CLI failed.",
            ),
          );
        else resolve(css);
      },
    );
    child.stdin.on("error", (error) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(input);
  });
}

function emitted(css) {
  const rules = new Map();
  postcss.parse(css).walkRules((rule) => {
    selectorParser((selectors) =>
      selectors.walkClasses((node) => {
        if (!rules.has(node.value)) rules.set(node.value, new Set());
        rules.get(node.value).add(rule.selector);
      }),
    ).processSync(rule.selector);
  });
  return rules;
}

export function measurements(css) {
  return {
    bytes: Buffer.byteLength(css),
    gzipBytes: gzipSync(css).length,
    hash: createHash("sha256").update(css).digest("hex"),
  };
}

export async function styles(project, catalog, selection, { compare, signal } = {}) {
  const { root, config } = project;
  const { text, directory, retained } = await stylesheet(project);
  const { bin, version } = installedCompiler(root);
  const scratch = await mkdtemp(await destination(root, ".crosswind/build-"));
  const explicit = selection.candidates;
  const selected = candidates(catalog, selection.entries, explicit);
  const all = Object.keys(catalog.entries);
  const sources = config.sources ?? ["src"];
  const builds = {};
  async function render(label, tokens, folders = []) {
    const list = join(scratch, label + ".txt");
    await writeFile(list, lines(tokens));
    const refs = [list, ...folders].map((file) => reference(directory, file));
    // A fresh CLI process prevents a previous build's deleted utilities surviving a swap.
    const css = await compile(bin, directory, [text, ...refs, ""].join("\n"), signal);
    builds[label] = measurements(css);
    return { css, rules: emitted(css) };
  }
  try {
    const { css, rules } = await render("selected", selected);
    const missing = (config.required ?? []).filter((token) => !rules.has(token));
    const excluded = all.filter((id) => !selection.entries.includes(id));
    let removed;
    if (compare) {
      const complete = await render("allEntries", candidates(catalog, all, explicit));
      const referenceFiles = sources.map((source) =>
        inside(root, resolve(root, source), "sources"),
      );
      const full = await render("fullSource", explicit, referenceFiles);
      for (const token of selected) {
        if (!rules.has(token) && (complete.rules.has(token) || full.rules.has(token)))
          missing.push(token);
      }
      removed = unique([...full.rules.keys()].filter((token) => !rules.has(token)));
    }
    if (missing.length)
      throw new LocalError(
        "CW_MISSING_RULE",
        `Selected CSS is missing required utilities: ${unique(missing).join(", ")}.`,
        { missing: unique(missing), builds },
      );
    return {
      css,
      rules,
      selected,
      report: {
        compiler: `tailwindcss/${version}`,
        builds,
        excluded,
        removed,
        retainedSources: retained,
        referenceSources: compare ? sources : undefined,
        unmatchedContent: explicit.filter((token) => !rules.has(token)),
      },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
