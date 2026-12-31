const config = require("./theme.cjs");
module.exports = function runtime(registry) {
  // Compile only the selected components plus the editor's permitted spacing.
  function select(snapshot) {
    const entries = new Set(["shell"]);
    const candidates = new Set();
    for (const document of snapshot.documents) {
      for (const block of document.blocks) {
        if (!Object.hasOwn(registry, block))
          throw new Error(
            "CW_UNMAPPED_BLOCK. Unmapped WordPress block " + block + " in page " + document.id +
            ". Import its component in components/registry.mjs, map the block in blocks and rebuild the release.",
          );
        entries.add(registry[block]);
      }
      for (const token of document.candidates) {
        if (token !== "lg:py-24") throw new Error("Unsupported spacing on page " + document.id);
        candidates.add(token);
      }
    }
    return { entries: [...entries], candidates: [...candidates] };
  }
  return { config, select };
};
