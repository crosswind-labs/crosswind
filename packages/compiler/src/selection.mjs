import { parseSelection } from "@crosswindcss/protocol";
/** Build-time catalog entries plus the candidates a selector already found in content. */
export function unionCandidates(artifact, selection) {
  parseSelection(selection, artifact.catalog);
  const selected = [...new Set(selection.entries)].sort();
  const candidates = new Set(selection.candidates ?? []);
  for (const entry of selected) {
    const record = artifact.catalog.entries[entry];
    for (const candidate of record.candidates) candidates.add(candidate);
  }
  return { selected, candidates: [...candidates].sort() };
}

/** Shared by the v1 authoring adapter and the portable release entry. */
export async function compileSelection(artifact, runtime, snapshot, compileCandidates) {
  if (typeof runtime?.select !== "function")
    throw new Error("Compiler package must export select(snapshot). Rebuild the release.");
  const selection = await runtime.select(snapshot);
  const { selected, candidates } = unionCandidates(artifact, selection);
  const result = await compileCandidates({
    config: runtime.config,
    css: artifact.css,
    candidates,
    tailwindVersion: artifact.compiler.tailwind,
    stylesheets: artifact.compiler.stylesheets,
    plugins: runtime.__crosswindPlugins,
  });
  const { baselineBytes, baselineGzipBytes } = artifact;
  return {
    ...result,
    // Keep document-level coverage and diagnostics out of the published manifest.
    metadata: {
      selectedEntries: selected,
      catalogEntries: Object.keys(artifact.catalog.entries).length,
      candidateCount: candidates.length,
      buildMs: result.buildMs,
      ...(baselineBytes === undefined ? {} : { baselineBytes }),
      ...(baselineGzipBytes === undefined ? {} : { baselineGzipBytes }),
    },
  };
}
