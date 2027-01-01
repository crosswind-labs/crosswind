import { createHash } from "node:crypto";

// WordPress journals at most 64 edits. A missing cursor always costs a full
// read. No persisted inventory, database migration or shared cache is required.
const windowSize = 64;
const maxBytes = 4 * 1024 * 1024;
const maxDocuments = 100_000;
const delta = "crosswind-wordpress-delta-v1";
const positive = (n) => Number.isSafeInteger(n) && n > 0;

function validateDocuments(documents, type) {
  let previous = 0;
  for (const document of documents) {
    const id = document?.id;
    type ??= typeof id;
    if (
      typeof id !== type ||
      !["number", "string"].includes(type) ||
      !positive(Number(id)) ||
      String(Number(id)) !== String(id) ||
      Number(id) <= previous ||
      !Array.isArray(document.blocks)
    )
      throw new Error("Invalid WordPress document or post order.");
    previous = Number(id);
  }
  return type;
}

function metadata(snapshot, cursor, projection, type) {
  const sequence = snapshot.sourceSequence;
  const scope = /^([0-9a-f]{64})\.([1-9][0-9]{0,15})$/.exec(cursor ?? "");
  if (
    !scope ||
    (projection !== null && projection !== "styles-v1") ||
    !positive(sequence) ||
    scope[2] !== String(sequence) ||
    !["inventory-" + sequence, "managed-" + sequence].includes(snapshot.contentRevision) ||
    snapshot.publishing !== true ||
    snapshot.documents.length > maxDocuments
  )
    throw new Error("Invalid WordPress inventory cursor or revision.");
  return {
    cursor,
    scope: scope[1],
    family: snapshot.contentRevision.split("-")[0],
    sequence,
    projection,
    siteId: snapshot.siteId,
    type: validateDocuments(snapshot.documents, type),
  };
}

function reconstruct(base, patch, next) {
  const { snapshot, removed } = patch;
  const distance = next.sequence - base.sequence;
  if (
    patch.base !== base.cursor ||
    next.scope !== base.scope ||
    next.siteId !== base.siteId ||
    next.family !== base.family ||
    next.projection !== base.projection ||
    distance < 1 ||
    distance > windowSize ||
    !Array.isArray(removed) ||
    removed.length + snapshot.documents.length > distance ||
    removed.length + snapshot.documents.length === 0
  )
    throw new Error("WordPress inventory base does not match this patch.");

  const deleted = new Set(removed);
  if (deleted.size !== removed.length || !removed.every(positive))
    throw new Error("Invalid WordPress removals.");
  const documents = new Map();
  for (const document of JSON.parse(base.json)) {
    const id = Number(document.id);
    if (!deleted.has(id)) documents.set(id, document);
  }
  for (const document of snapshot.documents) {
    const id = Number(document.id);
    if (deleted.has(id)) throw new Error("Conflicting WordPress post changes.");
    documents.set(id, document);
  }
  // All metadata comes from the new snapshot. Keep the original ID wire type.
  return {
    ...snapshot,
    documents: [...documents.values()].sort((a, b) => Number(a.id) - Number(b.id)),
  };
}

export async function readWordPressResponse(response) {
  if (!response.body) throw new Error("Missing WordPress response body.");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error("WordPress response exceeds 4 MiB.");
    chunks.push(chunk);
  }
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    // Parser messages can include fragments of private content.
    throw new Error("Invalid WordPress inventory JSON.");
  }
  return {
    data,
    cursor: response.headers.get("X-Crosswind-Inventory"),
    projection: response.headers.get("X-Crosswind-Documents"),
  };
}

// One cache per serving Platform. Store serialized documents so a selector
// cannot mutate a later job's base. Bind every base to the entire read scope.
export class WordPressInventories {
  #bases = new Map();
  #bytes = 0;

  #drop(key) {
    const item = this.#bases.get(key);
    if (item) this.#bytes -= item.bytes;
    this.#bases.delete(key);
  }

  async snapshot(env, read, validate, signal) {
    const key = createHash("sha256")
      .update(JSON.stringify([
        env.agency_id, env.id, env.project, env.site_id, env.content_url,
        env.credentials.token, env.credentials.contentHeaders,
      ]))
      .digest("hex");
    const previous = this.#bases.get(key);
    let base = previous;
    for (;;) {
      signal?.throwIfAborted();
      const { data, cursor, projection } = await read(base?.cursor);
      signal?.throwIfAborted();
      const patch = data?.format === delta;
      let snapshot, next;
      try {
        if (!patch && data?.format !== undefined)
          throw new Error("Unsupported WordPress inventory format.");
        snapshot = validate(patch ? data.snapshot : data);
        if (!patch && !cursor) {
          // Older plugins ignore negotiation and return the complete catalog.
          if (this.#bases.get(key) === base) this.#drop(key);
          return snapshot;
        }
        next = metadata(snapshot, cursor, projection, patch ? base?.type : undefined);
        if (patch) {
          if (!base) throw new Error("Unexpected WordPress patch without a base.");
          snapshot = reconstruct(base, data, next);
        } else if (previous?.scope === next.scope && next.sequence < previous.sequence) {
          throw new Error("WordPress sequence went backwards. Resync the catalog.");
        }
      } catch (error) {
        // Only repair a bad patch once. HTTP errors and aborts propagate.
        if (!patch || !base) throw error;
        if (this.#bases.get(key) === base) this.#drop(key);
        base = undefined;
        continue;
      }

      if (snapshot.documents.length > maxDocuments ||
          Buffer.byteLength(JSON.stringify(snapshot)) > maxBytes)
        throw new Error("Reconstructed WordPress inventory exceeds 4 MiB or 100,000 documents.");
      if (this.#bases.get(key) === base) {
        this.#drop(key);
        next.json = JSON.stringify(snapshot.documents);
        next.bytes = Buffer.byteLength(next.json);
        while (this.#bytes + next.bytes > 16 * 1024 * 1024 || this.#bases.size >= 32)
          this.#drop(this.#bases.keys().next().value);
        this.#bases.set(key, next);
        this.#bytes += next.bytes;
      }
      return snapshot;
    }
  }
}
