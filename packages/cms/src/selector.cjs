/** This module is bundled into compiler releases. Keep it independent of server credentials and I/O. */
function isName(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Jobs keep a short error message. The full inventory report stays with the selector.
function label(value) {
  return JSON.stringify(String(value).slice(0, 120));
}

class UnmappedBlockError extends Error {
  constructor(coverage, mappingFile) {
    const { documentId, documentType, locale, block } = coverage.unknown[0];
    const id = documentId == null ? "" : " ID " + label(documentId);
    const language = locale ? " (locale " + label(locale) + ")" : "";
    const others = new Set(coverage.unknown
      .filter((hit) => hit.block === block && hit.documentId !== documentId)
      .map((hit) => hit.documentId));
    const affected = others.size ? " Also used by " + [...others].slice(0, 3).map(label).join(", ") +
      (others.size > 3 ? " and " + (others.size - 3) + " more" : "") + "." : "";
    super(
      `CW_UNMAPPED_BLOCK in ${label(documentType)}${id}${language}. ` +
        `Map ${label(block)} in ${label(mappingFile)}.${affected}`,
    );
    this.code = "CW_UNMAPPED_BLOCK";
    Object.defineProperty(this, "coverage", { value: coverage });
  }
}

function createSelector({
  entries,
  baseEntries = [],
  coverage = "strict",
  ignore = [],
  mappingFile = "crosswind-runtime.cjs",
}) {
  if (coverage !== "legacy" && coverage !== "report" && coverage !== "strict")
    throw new TypeError("Expected coverage to be strict, report or legacy.");
  if (!isName(mappingFile)) throw new TypeError("Expected a mapping file name.");
  if (!Array.isArray(baseEntries) || !baseEntries.every(isName))
    throw new TypeError("Expected baseEntries to list catalog entries.");
  if (!Array.isArray(ignore) || !ignore.every(isName))
    throw new TypeError("Expected ignore to list block names.");
  const ignored = new Set(ignore);
  const registry = new Map();
  for (const [type, value] of Object.entries(entries)) {
    const mapped = Array.isArray(value) ? value : [value];
    if (!isName(type) || !mapped.every(isName))
      throw new TypeError(`Invalid catalog mapping for ${type}.`);
    if (ignored.has(type)) throw new TypeError(`Cannot map and ignore ${type}.`);
    if (mapped.length) registry.set(type, [...mapped]);
  }
  return function select(snapshot) {
    const selected = new Set(baseEntries),
      candidates = new Set();
    const report = coverage !== "legacy" && { mapped: [], ignored: [], unknown: [] };
    for (const doc of snapshot.documents) {
      if (!Array.isArray(doc.blocks) || !doc.blocks.every(isName))
        throw new TypeError("Expected a list of block names. Normalize CMS blocks before selection.");
      for (const block of new Set([doc.type, ...doc.blocks])) {
        const mapped = registry.get(block);
        if (mapped) for (const entry of mapped) selected.add(entry);
        if (!report) continue;
        // Some readers include the root type in blocks as well. Layout mappings are optional.
        if (block === doc.type && !mapped && !ignored.has(block)) continue;
        const hit = {
          documentId: doc.id ?? null,
          documentType: doc.type,
          ...(doc.locale && { locale: doc.locale }),
          block,
        };
        if (mapped) report.mapped.push({ ...hit, entries: [...mapped] });
        else if (ignored.has(block)) report.ignored.push(hit);
        else report.unknown.push(hit);
      }
      for (const candidate of doc.candidates) candidates.add(candidate);
    }
    if (coverage === "strict" && report.unknown.length)
      throw new UnmappedBlockError(report, mappingFile);
    return {
      entries: [...selected].sort(),
      candidates: [...candidates].sort(),
      ...(report && { coverage: report }),
    };
  };
}

exports.createSelector = createSelector;
exports.UnmappedBlockError = UnmappedBlockError;
