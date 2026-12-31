export function validateInventory(site, siteId, sources) {
  if (
    typeof site !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(site) ||
    !(
      (typeof siteId === "string" && siteId.length > 0 && siteId.length <= 256) ||
      (Number.isSafeInteger(siteId) && siteId > 0)
    ) ||
    !Array.isArray(sources) ||
    !sources.length ||
    sources.some((source) => typeof source !== "function")
  ) {
    throw new TypeError("A snapshot requires a site, CMS installation ID and sources.");
  }
}

function sortedStrings(values) {
  if (!Array.isArray(values) || values.some((value) => typeof value !== "string" || !value))
    throw new TypeError("Expected a list of block names or CSS candidates.");
  return [...new Set(values)].sort();
}

export async function readSnapshot({ site, siteId, sourceSequence, sources }) {
  validateInventory(site, siteId, sources);
  if (!Number.isSafeInteger(sourceSequence) || sourceSequence < 1)
    throw new TypeError("A snapshot requires a positive source sequence.");
  const snapshot = {
    version: 1,
    site,
    siteId,
    sourceSequence,
    contentRevision: `cms-${sourceSequence}`,
    publishing: true,
    documents: [],
  };
  let bytes = Buffer.byteLength(JSON.stringify(snapshot));
  const documents = new Map();
  for (const source of sources) {
    for await (const item of source()) {
      if (
        typeof item?.id !== "string" ||
        !item.id ||
        typeof item.type !== "string" ||
        !item.type ||
        (item.locale !== undefined && (typeof item.locale !== "string" || !item.locale))
      ) {
        throw new TypeError("Invalid CMS inventory document.");
      }
      const { id, type, locale } = item;
      const key = JSON.stringify([type, id, locale ?? ""]);
      if (documents.has(key))
        throw new Error(`Duplicate CMS document ${key}. Check pagination and source scopes.`);
      const doc = {
        id,
        type,
        ...(locale && { locale }),
        blocks: sortedStrings(item.blocks),
        candidates: sortedStrings(item.candidates),
      };
      bytes += Buffer.byteLength(JSON.stringify(doc)) + (documents.size ? 1 : 0);
      if (bytes > 4 * 1024 * 1024 || documents.size >= 100_000)
        throw new Error("Complete CMS inventory exceeds the snapshot limit.");
      documents.set(key, doc);
    }
  }
  snapshot.documents = [...documents.keys()].sort().map((key) => documents.get(key));
  return snapshot;
}
