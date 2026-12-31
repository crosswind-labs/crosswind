import { parseInventory } from "@crosswindcss/protocol";
import { digest } from "./artifacts.mjs";

// A prepared release pins the selector, mapping, catalog, theme, plugins and
// compiler. Raw authoring inputs can still import mutable files from disk.
export function styleKey(artifact, release, environment, snapshot) {
  if (
    artifact.format !== "crosswind-managed-release" ||
    artifact.styleInputs !== "blocks-and-candidates-v1"
  )
    return;
  const { documents, publishing } = parseInventory(snapshot);
  if (!publishing) return;
  // Even opted-in releases must process variants unless they explicitly have
  // no effect on this selection contract.
  if (documents.some((doc) => Object.keys(doc.variants ?? {}).length)) return;
  const scope = digest(
    JSON.stringify([
      environment.agency_id,
      environment.id,
      snapshot.site,
      snapshot.siteId,
      release.release,
      release.artifact_hash,
    ]),
  );
  // Preserve order and document boundaries. No source text or IDs are retained.
  const inputs = digest(
    JSON.stringify(
      documents.map(({ type, locale, blocks, candidates }) => [
        type,
        locale,
        blocks,
        candidates,
      ]),
    ),
  );
  return { scope, inputs };
}

// Only the built-in CompilationMetadata fields describe the CSS selection.
// A custom compiler may add document IDs, page revisions or other per-save data.
const metrics = new Set([
  "catalogEntries",
  "candidateCount",
  "buildMs",
  "baselineBytes",
  "baselineGzipBytes",
]);
function reusableMetadata(metadata = {}) {
  if (!metadata || Object.getPrototypeOf(metadata) !== Object.prototype)
    return false;
  return Object.entries(metadata).every(([name, value]) =>
    name === "selectedEntries"
      ? Array.isArray(value) &&
        value.every((entry) => typeof entry === "string")
      : metrics.has(name) && Number.isFinite(value),
  );
}

// Keep only the last verified result per release in this worker. A restart,
// eviction or changed selection costs one compile. Never cache a manifest.
export class StyleCache {
  #items = new Map();
  #bytes = 0;
  constructor(maxBytes = 16 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }

  read(key) {
    if (!key) return;
    const item = this.#items.get(key.scope);
    if (item?.inputs === key.inputs) return JSON.parse(item.value);
  }

  remember(key, { css, metadata }) {
    if (!key) return;
    this.#remove(key.scope);
    if (typeof css !== "string" || !reusableMetadata(metadata)) return;
    const value = JSON.stringify({ css, metadata });
    const bytes = Buffer.byteLength(value);
    if (bytes > this.maxBytes) return;
    while (this.#bytes + bytes > this.maxBytes || this.#items.size >= 128) {
      this.#remove(this.#items.keys().next().value);
    }
    this.#bytes += bytes;
    this.#items.set(key.scope, { inputs: key.inputs, bytes, value });
  }

  #remove(scope) {
    const item = this.#items.get(scope);
    if (item) {
      this.#bytes -= item.bytes;
      this.#items.delete(scope);
    }
  }
}
