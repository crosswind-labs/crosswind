import { parseInventory, parseSelection } from "@crosswindcss/protocol";
import { loadConfig, projectFile } from "./config.mjs";
import { resolveEntries } from "./registry.mjs";
import { LocalError, readJson, unique } from "./files.mjs";

// A reader may ignore its signal. The feed still needs to stop when the app
// exits, and a stalled CMS request must become a visible stale refresh.
async function withDeadline(signal, operation) {
  signal?.throwIfAborted();
  const deadline = new AbortController();
  // A Promise alone does not keep a CLI process alive during a stalled read.
  const timer = setTimeout(() => deadline.abort(), 30_000);
  const active = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(active.reason);
    active.addEventListener("abort", cancel, { once: true });
  });
  try {
    return await Promise.race([operation(active), stopped]);
  } finally {
    clearTimeout(timer);
    active.removeEventListener("abort", cancel);
  }
}

export async function projectFor(options) {
  const project = await loadConfig(options);
  const mapping = await resolveEntries(project.config, project.root);
  return { ...project, mapping };
}

export async function readInventory({ root, config }, { fixture, signal, drafts = false } = {}) {
  const live = !fixture && config.content.read;
  const source = live ? "live" : (fixture ?? config.content.fixture);
  let snapshot;
  if (live) {
    try {
      snapshot = await withDeadline(signal, (active) => config.content.read({ signal: active }));
    } catch (error) {
      // Provider errors can contain authorization headers or full document bodies.
      signal?.throwIfAborted();
      const code = /^[A-Z][A-Z0-9_]{1,47}$/.test(error?.code) ? ` (${error.code})` : "";
      throw new LocalError(
        "CW_INVENTORY_UNAVAILABLE",
        `The live inventory read failed${code}. Check content.read and its credentials.`,
      );
    }
  } else {
    snapshot = await readJson(await projectFile(root, source, "content fixture"));
  }
  parseInventory(snapshot);
  if (!drafts && !snapshot.publishing) {
    throw new LocalError(
      "CW_UNPUBLISHED_INVENTORY",
      "Use a complete published inventory. Only local development accepts --drafts.",
    );
  }
  return { snapshot, source };
}

function unmapped(unknown, mappingFile, blocks) {
  const { documentId, block, documentType, locale } = unknown[0];
  const suggestion = blocks.find((key) => block.startsWith(key) || key.startsWith(block));
  throw new LocalError(
    "CW_UNMAPPED_BLOCK",
    `${documentType} ${documentId}${locale ? " (" + locale + ")" : ""} uses ${block}. Add a mapping in ${mappingFile}.` +
      (suggestion ? ` Check the existing ${suggestion} mapping.` : ""),
    { mappingFile, unknown },
  );
}

// Keep attribution alongside selection. Never run an arbitrary user selector once
// per page, since its choice can depend on the complete snapshot.
export async function selectInventory({ config, mapping }, snapshot, catalog, signal) {
  const { entries, baseEntries, mappingFile } = mapping;
  let custom;
  if (config.select) {
    let result;
    try {
      result = await withDeadline(signal, () => config.select(snapshot));
    } catch {
      signal?.throwIfAborted();
      throw new LocalError(
        "CW_SELECTION_FAILED",
        "The custom selector failed. Check select() with this inventory.",
      );
    }
    custom = parseSelection(result, catalog);
  }
  const ignored = new Set([...(config.content.ignore ?? []), ...(custom?.ignored ?? [])]);
  const handled = new Set(custom?.handled);
  const selected = new Set([...baseEntries, ...(custom?.entries ?? [])]);
  const candidates = new Set(custom?.candidates ?? []);
  const coverage = { mapped: [], ignored: [], unknown: [] };
  const reported = new Map();
  const key = (hit) => JSON.stringify([hit.documentType, hit.documentId, hit.locale, hit.block]);
  if (custom?.coverage) {
    for (const kind of ["mapped", "ignored", "unknown"]) {
      for (const hit of custom.coverage[kind]) reported.set(key(hit), { kind, hit });
    }
  }
  const pages = [];
  for (const doc of snapshot.documents) {
    const page = {
      id: doc.id,
      type: doc.type,
      locale: doc.locale,
      blocks: [],
      candidates: unique(doc.candidates),
    };
    for (const candidate of page.candidates) candidates.add(candidate);
    for (const block of new Set([doc.type, ...doc.blocks])) {
      const hit = { documentId: doc.id, documentType: doc.type, locale: doc.locale, block };
      const declared = reported.get(key(hit));
      const ids = Object.hasOwn(entries, block) ? [entries[block]].flat() : [];
      // The root is metadata unless the application also maps it to a layout.
      if (
        block === doc.type &&
        !doc.blocks.includes(block) &&
        !ids.length &&
        !declared &&
        !handled.has(block) &&
        !ignored.has(block)
      )
        continue;
      if (declared?.kind === "ignored" || ignored.has(block)) {
        coverage.ignored.push(hit);
        continue;
      }
      const mapped = declared?.kind === "mapped" ? declared.hit.entries : ids;
      if (declared?.kind === "unknown" || (!mapped.length && !handled.has(block))) {
        coverage.unknown.push(hit);
        continue;
      }
      for (const id of mapped) selected.add(id);
      coverage.mapped.push({ ...hit, entries: mapped });
      const variants =
        doc.variants && Object.hasOwn(doc.variants, block) ? doc.variants[block] : undefined;
      page.blocks.push({ block, entries: mapped, ...(variants && { variants }) });
    }
    pages.push(page);
  }
  if (coverage.unknown.length) unmapped(coverage.unknown, mappingFile, Object.keys(entries));
  const result = parseSelection(
    {
      entries: unique(selected),
      candidates: unique(candidates),
      coverage,
      ...(custom?.diagnostics && { diagnostics: custom.diagnostics }),
    },
    catalog,
  );
  return { ...result, pages };
}
