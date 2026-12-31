import type { ManagedManifest, Scope } from "./index.js";
import type { WordPressDelivery } from "./wordpress.js";

export interface FallbackManifest {
  version: 1;
  scope: Scope;
  release: string;
  revision: string;
  assetBase: string;
  manifest: ManagedManifest;
  href: string;
}

export interface FallbackOptions {
  delivery: WordPressDelivery;
  readManifest(options: { signal: AbortSignal }): Promise<ManagedManifest>;
  /** Application directory. Defaults to process.cwd(). */
  root?: string;
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  pollMs?: number;
}

export function prepareFallback(options: FallbackOptions): Promise<FallbackManifest>;
