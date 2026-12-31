import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { parseSelection } from "@crosswindcss/protocol";
import { analyze, candidates, trace } from "./catalog.mjs";
import { projectFile } from "./config.mjs";
import { destination, lines, LocalError, unique, writeChanged } from "./files.mjs";
import { projectFor, readInventory, selectInventory } from "./inventory.mjs";
import { styles } from "./stylesheet.mjs";

export { resolveEntries } from "./registry.mjs";
export { init } from "./init.mjs";
export { defineConfig } from "./config.mjs";
export { develop } from "./watch.mjs";

async function evaluate(options) {
  const project = await projectFor(options);
  const signal = options.signal ?? new AbortController().signal;
  const { snapshot, source } = await readInventory(project, { fixture: options.fixture, signal });
  const selection = await selectInventory(project, snapshot, undefined, signal);
  const catalog = await analyze(project, signal);
  parseSelection(selection, catalog);
  const result = await styles(project, catalog, selection, { compare: options.compare, signal });
  signal.throwIfAborted();
  return { project, snapshot, source, selection, catalog, ...result };
}

async function reportFor(result, output) {
  const { project, snapshot, source, selection, catalog, report } = result;
  const file = await destination(project.root, ".crosswind/report.json");
  let previous;
  try {
    previous = JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  const before = Array.isArray(previous?.entries) ? previous.entries : [];
  return {
    ok: true,
    source,
    site: snapshot.site,
    sourceSequence: snapshot.sourceSequence,
    contentRevision: snapshot.contentRevision,
    fingerprint: catalog.fingerprint,
    entries: selection.entries,
    entryChanges: {
      added: selection.entries.filter((id) => !before.includes(id)),
      removed: before.filter((id) => !selection.entries.includes(id)),
    },
    explicitCandidates: selection.candidates.length,
    documents: snapshot.documents.length,
    coverage: selection.coverage,
    diagnostics: selection.diagnostics ?? [],
    ...report,
    output,
  };
}

async function perform(options, output) {
  const result = await evaluate(options);
  const { root, config } = result.project;
  const file = output === undefined ? undefined : await destination(root, output);
  if (file && (!file.endsWith(".css") || file === (await projectFile(root, config.css))))
    throw new LocalError("CW_OUTPUT_PATH", "Choose a .css output separate from your CSS source.");
  const report = await reportFor(result, file ? relative(root, file) : undefined);
  const candidatesFile = await destination(root, ".crosswind/used.txt");
  const reportFile = await destination(root, ".crosswind/report.json");
  options.signal?.throwIfAborted();
  await writeChanged(candidatesFile, lines(result.selected));
  if (file) await writeChanged(file, result.css);
  await writeChanged(reportFile, JSON.stringify(report, null, 2) + "\n");
  return report;
}

export function check(options = {}) {
  return perform(options);
}

export function build(options = {}) {
  return perform(options, options.output ?? ".crosswind/site.css");
}

export async function explain(options = {}) {
  const { page, candidate } = options;
  if (Boolean(candidate) === Boolean(page) || (candidate && /\s/.test(candidate)))
    throw new LocalError("CW_EXPLAIN_QUERY", "Specify one class or --page <id>.");
  const { project, catalog, selection, rules } = await evaluate(options);
  if (page) {
    const pages = selection.pages.filter((doc) => doc.id === page);
    if (!pages.length)
      throw new LocalError("CW_PAGE_UNKNOWN", `No inventory document has ID ${page}.`);
    return {
      ok: true,
      pages: pages.map((doc) => {
        const entries = unique([
          ...project.mapping.baseEntries,
          ...doc.blocks.flatMap((row) => row.entries),
        ]);
        const emitted = candidates(catalog, entries, doc.candidates).filter((token) =>
          rules.has(token),
        );
        return { ...doc, entries, emitted };
      }),
    };
  }
  const entries = selection.entries.filter((id) =>
    catalog.entries[id].candidates.includes(candidate),
  );
  const pages = selection.pages.flatMap((doc) => {
    const blocks = doc.blocks
      .filter((hit) => hit.entries.some((id) => entries.includes(id)))
      .map((hit) => hit.block);
    const explicit = doc.candidates.includes(candidate);
    return blocks.length || explicit
      ? [{ id: doc.id, type: doc.type, locale: doc.locale, blocks, explicit }]
      : [];
  });
  const explicit = selection.candidates.includes(candidate);
  const shared = entries.filter((entry) => project.mapping.baseEntries.includes(entry));
  const selectors = [...(rules.get(candidate) ?? [])];
  const origins = entries.length
    ? (await trace(project, candidate, entries, options.signal)).entries
    : {};
  return {
    ok: selectors.length > 0,
    candidate,
    entries,
    shared,
    explicit,
    pages,
    selectors,
    origins,
  };
}
