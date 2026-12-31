import type { WordPressMirrorOptions } from "./wordpress.js";

export interface AssetHandlerOptions extends WordPressMirrorOptions {
  /** Pinned WordPress uploads directory from the verified build fallback. */
  assetBase: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createAssetHandler(
  options: AssetHandlerOptions,
): (request: Request) => Promise<Response>;
