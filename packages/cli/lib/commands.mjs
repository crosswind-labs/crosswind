import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "./config.mjs";
import { demo } from "./example.mjs";
import { LocalError } from "./files.mjs";
import { build, check, develop, explain, init } from "./local.mjs";
import { launch } from "./watch.mjs";

const syntax = {
  demo: "[--output new-folder] [--port number] [--offline]",
  init: "[directory] [--css path] [--registry path] [--registry-export name] [--fixture path] [--framework next] [--cms wordpress] [--dry-run | --apply]",
  dev: "[--once] [--drafts] [-- <watch command>]",
  check: "[--compare]",
  explain: "<utility> | --page <id>",
  build: "[--output file.css] [--compare]",
  preview: "[-- <renderer command>]",
};

function optionsFor(command, args) {
  const extra = {
    demo: ["output", "port", "offline"],
    init: ["css", "registry", "registry-export", "framework", "cms", "dry-run", "apply"],
    dev: ["once", "drafts"],
    check: ["compare"],
    build: ["output", "compare"],
    explain: ["page"],
    preview: [],
  };
  if (!Object.hasOwn(extra, command))
    throw new LocalError("CW_UNKNOWN_COMMAND", "Run crosswind --help for the available commands.");
  const flags = ["once", "drafts", "offline", "compare", "apply", "dry-run", "json"];
  const common = command === "demo" ? ["json"] : ["json", "config", "directory", "fixture"];
  const separator = args.indexOf("--");
  const child =
    ["dev", "preview"].includes(command) && separator >= 0 ? args.slice(separator + 1) : undefined;
  const { values, positionals } = parseArgs({
    args: child ? args.slice(0, separator) : args,
    allowPositionals: true,
    options: Object.fromEntries(
      [...common, ...extra[command]].map((name) => [
        name,
        { type: flags.includes(name) ? "boolean" : "string" },
      ]),
    ),
  });
  if (
    positionals.length > (["init", "explain"].includes(command) ? 1 : 0) ||
    (child && (!child.length || values.once)) ||
    (command === "init" && positionals.length && values.directory)
  )
    throw new LocalError("CW_ARGUMENTS", `Use crosswind ${command} ${syntax[command]}.`);
  const options = {
    ...values,
    command: child,
    dryRun: values["dry-run"],
    registryExport: values["registry-export"],
    directory: values.directory ?? (command === "init" ? positionals[0] : undefined),
    candidate: command === "explain" ? positionals[0] : undefined,
  };
  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535)
      throw new LocalError("CW_PORT", "Choose a port between 0 and 65535.");
    options.port = port;
  }
  return options;
}

function printReport(result) {
  console.log(`${result.documents} documents · ${result.source} · ${result.contentRevision}`);
  console.log("Selected   " + result.entries.join(", "));
  if (result.excluded.length) console.log("Excluded   " + result.excluded.join(", "));
  for (const [name, build] of Object.entries(result.builds))
    console.log(`${name.padEnd(12)} ${build.bytes} bytes · ${build.gzipBytes} gzip`);
  if (result.removed?.length)
    console.log("Full source only   " + result.removed.slice(0, 12).join(", "));
  if (result.unmatchedContent.length)
    console.log("No matching CSS for   " + result.unmatchedContent.join(", "));
  if (result.output) console.log("Wrote " + result.output);
}

function printExplanation(result) {
  if (result.candidate) {
    console.log(
      `${result.candidate}   ${result.ok ? result.selectors.join(", ") : "no emitted rule"}`,
    );
    if (result.shared.length) console.log("Shared   " + result.shared.join(", "));
    if (result.explicit) console.log("Included by content or a custom selector.");
    for (const [name, record] of Object.entries(result.origins)) {
      for (const origin of record.origins) {
        const chain = origin.chain
          .map((step) => step.export || step.file)
          .filter((label, i, all) => label !== all[i - 1]);
        const source = origin.chain.at(-1)?.file ?? origin.kind;
        const loc = origin.span ? `:${origin.span.line}:${origin.span.column}` : "";
        console.log(
          [name, ...chain, origin.binding].filter(Boolean).join(" → ") + "   " + source + loc,
        );
      }
    }
  }
  for (const page of result.pages) {
    const blocks = page.blocks.map((block) =>
      block.variants?.length
        ? `${block.block} (${block.variants.join(", ")})`
        : (block.block ?? block),
    );
    console.log(`${page.type} ${page.id}   ${blocks.join(", ")}`);
    if (page.entries) console.log("Entries   " + page.entries.join(", "));
    if (page.emitted) console.log("Emitted   " + page.emitted.join(", "));
  }
}

export async function localMain(command, args, signal) {
  if (args[0] === "--help" && Object.hasOwn(syntax, command)) {
    console.log(`crosswind ${command} ${syntax[command]}\nUse --json for structured output.`);
    return;
  }
  const options = { ...optionsFor(command, args), signal };
  const print = (value) => console.log(JSON.stringify(value));
  if (command === "demo") {
    return demo({
      ...options,
      onProgress(event) {
        if (event.phase === "install") {
          console.error(
            `Example in ${event.directory}\nInstalling Tailwind ${event.version} (about 8 MB on macOS ARM64, varies by platform).`,
          );
        } else if (options.json) print(event);
        else console.log(`Open ${event.url} · Press Ctrl+C to stop.`);
      },
    });
  }
  if (command === "init") {
    const plan = await init(options);
    if (options.json) return print(plan);
    if (!plan.changes.length) return console.log("No changes needed.");
    if (!process.stdin.isTTY || options.dryRun || options.apply) {
      for (const change of plan.changes) console.log(`${change.path}\n${change.after}`);
      for (const dep of plan.dependencies) console.log(dep.name, dep.version ?? "missing");
    }
    return console.log(
      plan.applied
        ? "Applied. Run crosswind check --compare."
        : "Review the changes and repeat with --apply.",
    );
  }
  if (command === "dev") {
    const result = await develop({
      ...options,
      onRefresh(event) {
        if (options.json) print(event);
        else if (event.stale)
          console.error(`Stale inventory. Last refreshed ${event.refreshedAt}. ${event.reason}`);
        else
          console.log(
            `${event.source} · ${event.count} content candidates · ${event.changed ? "updated" : "unchanged"}`,
          );
      },
    });
    return result.exitCode;
  }
  if (command === "explain") {
    const result = await explain(options);
    if (options.json) print(result);
    else printExplanation(result);
    return result.ok ? 0 : 1;
  }
  if (command === "preview") {
    const { root, config } = await loadConfig(options);
    const renderer = options.command ?? config.preview?.command;
    if (!renderer)
      throw new LocalError(
        "CW_RENDERER_REQUIRED",
        "Set preview.command or run crosswind preview -- <renderer command>. Read CROSSWIND_CSS in that renderer.",
      );
    const result = await build(options);
    const css = resolve(root, result.output);
    if (options.json) print({ ...result, routesChecked: [], statesChecked: [] });
    else
      console.log(
        `Starting the project renderer with CROSSWIND_CSS=${css}. No browser checks have run.`,
      );
    return launch(renderer, root, signal, { CROSSWIND_CSS: css }, options.json);
  }
  const result = command === "build" ? await build(options) : await check(options);
  if (options.json) print(result);
  else printReport(result);
}
