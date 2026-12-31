import {
  count,
  dictionary,
  digest,
  identifier,
  invalid,
  list,
  literal,
  optional,
  positive,
  shape,
  text,
} from "./fields.mjs";

const one = literal(1);
const strings = list(text);
const candidates = list((value, path) => {
  const token = text(value, path);
  if (/\s/.test(token)) invalid(path, "expected one CSS candidate");
  return token;
});
const diagnostics = list(
  shape({ code: text, message: text, file: optional(text) }),
);
const catalogFields = {
  entries: dictionary(
    shape({
      candidates,
      sources: optional(strings),
      assets: optional(strings),
      external: optional(strings),
      diagnostics: optional(diagnostics),
    }),
  ),
  generator: optional(text),
  fingerprint: optional(digest),
  sources: optional(dictionary(digest)),
  capabilities: optional(strings),
};
const catalog = shape({ schema_version: one, ...catalogFields });
export const compilerCatalog = shape({
  schema_version: optional(one),
  ...catalogFields,
});

/** @param {unknown} value */
export function parseCatalog(value) {
  return catalog(value, "catalog");
}

/** @param {unknown} value @param {string} path */
function siteId(value, path) {
  if (typeof value !== "string") return positive(value, path);
  if (value.length > 256) invalid(path, "CMS installation ID too long");
  return text(value, path);
}

const snapshotFields = {
  version: one,
  site: identifier,
  siteId,
  contentRevision: text,
  pageRevision: optional(text),
  /** @param {unknown} value @param {string} path */
  publishing(value, path) {
    return typeof value === "boolean"
      ? value
      : invalid(path, "expected a boolean");
  },
};
const snapshot = shape({
  ...snapshotFields,
  sourceSequence: optional(positive),
  documents: list((value) => value),
});
const inventory = shape({
  ...snapshotFields,
  sourceSequence: positive,
  documents: list(
    shape({
      id: text,
      type: text,
      locale: optional(text),
      blocks: strings,
      variants: optional(dictionary(strings)),
      candidates,
    }),
  ),
});
const event = shape({
  version: one,
  siteId,
  event: literal("content-changed"),
});

/** @param {unknown} value */
export function parseContentEvent(value) {
  return event(value, "content event");
}

/** Validate only the envelope for custom sources. @param {unknown} value */
export function parseSnapshot(value) {
  return snapshot(value, "snapshot");
}

/** @param {unknown} value */
export function parseInventory(value) {
  const parsed = inventory(value, "inventory");
  const seen = new Set();
  for (const [index, doc] of parsed.documents.entries()) {
    const key = JSON.stringify([doc.type, doc.id, doc.locale]);
    if (seen.has(key))
      invalid(`inventory.documents[${index}]`, "duplicate document");
    for (const block of Object.keys(doc.variants ?? {}))
      if (!doc.blocks.includes(block))
        invalid(`inventory.documents[${index}].variants`, "unknown block");
    seen.add(key);
  }
  return parsed;
}

const reference = {
  /** @param {unknown} value @param {string} path */
  documentId(value, path) {
    if (value === null) return null;
    return typeof value === "string" ? text(value, path) : count(value, path);
  },
  documentType: text,
  block: text,
  locale: optional(text),
};
const references = list(shape(reference));
const selection = shape({
  entries: strings,
  candidates: optional(candidates),
  handled: optional(strings),
  ignored: optional(strings),
  coverage: optional(
    shape({
      mapped: list(shape({ ...reference, entries: strings })),
      ignored: references,
      unknown: references,
    }),
  ),
  diagnostics: optional(diagnostics),
});

/** @param {string[]} names @param {object} entries @param {string} path */
export function checkEntries(names, entries, path) {
  for (const name of names)
    if (!Object.hasOwn(entries, name))
      invalid(path, `unknown catalog entry ${JSON.stringify(name)}`);
}

/**
 * @param {unknown} value
 * @param {import("./index.js").CompilerCatalog} [catalog]
 */
export function parseSelection(value, catalog) {
  const parsed = selection(value, "selection");
  if (catalog !== undefined) {
    const { entries } = compilerCatalog(catalog, "catalog");
    checkEntries(parsed.entries, entries, "selection.entries");
    for (const row of parsed.coverage?.mapped ?? [])
      checkEntries(row.entries, entries, "selection.coverage.mapped");
  }
  return parsed;
}
