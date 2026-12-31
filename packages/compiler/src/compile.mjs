import { compileSelection } from "./selection.mjs";

export { unionCandidates } from "./selection.mjs";

export async function compileCandidates(options) {
  if (options.tailwindVersion !== "4.3.5")
    return (await import("./v3.mjs")).compileCandidates(options);
  const { compileCandidates: compileV4 } = await import("./v4.mjs");
  // Public JS calls have no source tree. Only pinned Tailwind imports are available.
  if (options.stylesheets) return compileV4(options);
  const { collectStyles } = await import("./styles.mjs");
  const { css, stylesheets } = await collectStyles(options.css);
  return compileV4({ ...options, css, stylesheets });
}

export function compileRuntime(artifact, runtime, snapshot) {
  return compileSelection(artifact, runtime, snapshot, compileCandidates);
}
