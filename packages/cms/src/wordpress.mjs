import { parseInventory, parseSnapshot } from "@crosswindcss/protocol";

/** Turn one post's parse_blocks() tree into renderer names and explicit class names. */
function project(post, reusableBlocks) {
  if (!Number.isSafeInteger(post?.id) || post.id < 1)
    throw new TypeError("Expected a positive WordPress post ID.");
  const blocks = new Set();
  const candidates = new Set();
  const visiting = new Set();
  const expanded = new Set();
  const fail = (reason) => {
    throw new TypeError(`WordPress post ${post.id} has ${reason}.`);
  };

  function visit(nodes, depth) {
    if (!Array.isArray(nodes)) fail("an invalid block list");
    if (depth > 128) fail("too many nested blocks");
    for (const block of nodes) {
      const name = block?.blockName;
      if (name !== null && (typeof name !== "string" || !name.trim()))
        fail("a block without a valid blockName");
      const { attrs = {}, innerBlocks = [] } = block;
      // PHP encodes the empty associative array as [].
      if (!attrs || typeof attrs !== "object" || (Array.isArray(attrs) && attrs.length))
        fail("invalid block attributes");
      if (attrs.className !== undefined) {
        if (typeof attrs.className !== "string") fail("a non-string className");
        for (const token of attrs.className.split(/\s+/)) if (token) candidates.add(token);
      }
      if (!Array.isArray(innerBlocks)) fail("an invalid innerBlocks list");
      if (name === "core/block" && !innerBlocks.length) {
        const ref = attrs.ref;
        if (!Number.isSafeInteger(ref) || ref < 1) fail("an invalid reusable block reference");
        if (!Object.hasOwn(reusableBlocks, ref)) fail(`an unresolved reusable block ${ref}`);
        if (visiting.has(ref)) fail(`a cycle through reusable block ${ref}`);
        if (expanded.has(ref)) continue;
        visiting.add(ref);
        visit(reusableBlocks[ref], depth + 1);
        visiting.delete(ref);
        expanded.add(ref);
      } else {
        // null names mark freeform text. A core/block wrapper only references its contents.
        if (name && name !== "core/block") blocks.add(name);
        if (innerBlocks.length) visit(innerBlocks, depth + 1);
      }
    }
  }
  visit(post.blocks, 0);
  return {
    id: String(post.id),
    type: post.type,
    ...(post.locale !== undefined && { locale: post.locale }),
    blocks: [...blocks].sort(),
    candidates: [...candidates].sort(),
  };
}

/** Convert the stock WordPress catalog explicitly. Custom block parsers need their own adapter. */
export function inventoryFromWordPress(value, { sourceSequence, reusableBlocks = {} } = {}) {
  const snapshot = parseSnapshot(value);
  if (
    sourceSequence !== undefined &&
    snapshot.sourceSequence !== undefined &&
    sourceSequence !== snapshot.sourceSequence
  )
    throw new TypeError("The supplied source sequence conflicts with the WordPress catalog.");
  const { version, site, siteId, contentRevision, publishing, pageRevision } = snapshot;
  return parseInventory({
    version,
    site,
    siteId,
    contentRevision,
    publishing,
    sourceSequence: snapshot.sourceSequence ?? sourceSequence,
    ...(pageRevision !== undefined && { pageRevision }),
    documents: snapshot.documents.map((post) => project(post, reusableBlocks)),
  });
}
