import type { CompilerInput, PreparedRelease } from "@crosswindcss/protocol";

export type { CompilerInput, PreparedRelease } from "@crosswindcss/protocol";

/** Portable compiler release preparation. This module does not contact a service. */
export function prepare(
  artifact: CompilerInput,
  lockfile: Uint8Array,
  source?: string,
  assets?: Record<string, string>,
  resolveDir?: string,
): Promise<PreparedRelease>;
export function readAssets(directory: string): Promise<Record<string, string>>;

/** Standalone v3 executor for an isolated runner with a precomputed candidate selector. */
export function bundleStyleLibrary(): Promise<string>;
