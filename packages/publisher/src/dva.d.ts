export type CrosswindManifest = {
  version: 1;
  site: string;
  release: string;
  contentRevision: string;
  hash: string;
  cssUrl: string;
  mode?: "catalog";
  bytes?: number;
  gzipBytes?: number;
  builtAt?: string;
};

export type AssetPointer = {
  url: string;
  hash: string;
};

export type CrosswindAssets = {
  readonly css: Readonly<AssetPointer>;
};

export type PublicationIdentity = {
  site: string;
  release: string;
  revision: string;
};

export type DvaPublicationEvent = PublicationIdentity & {
  version: 1;
  id: string;
  sequence: number;
  action: "publish" | "unpublish" | "delete" | "move";
  paths: readonly string[];
  changes: ReadonlyArray<{
    source: string;
    kind: string;
    id: string;
    locale?: string | undefined;
  }>;
};

export type PreparedCrosswindRoute<R = unknown> = {
  revision?: string;
  data: R;
  assets?: Record<string, AssetPointer>;
};

export type PreparedCrosswindPublication<T, R = T> = PublicationIdentity & {
  data: T;
  assets?: Record<string, AssetPointer>;
  routes?: Readonly<Record<string, PreparedCrosswindRoute<R> | null>>;
};

export type VerifyCrosswindStylesheetOptions = {
  allowedOrigins?: readonly string[];
  baseUrl?: string;
  fetch?: typeof fetch;
  headers?: HeadersInit;
  timeoutMs?: number;
};

export type PrepareCrosswindPublicationOptions<T, R = T> = {
  mode?: "snapshot" | "route";
  readManifest: (event: DvaPublicationEvent) => Promise<CrosswindManifest>;
  verify?: (manifest: Readonly<CrosswindManifest>) => Promise<boolean>;
  allowedOrigins?: readonly string[];
  fetch?: typeof fetch;
  timeoutMs?: number;
  prepareData: (
    event: DvaPublicationEvent,
    assets: CrosswindAssets,
    manifest: Readonly<CrosswindManifest>,
  ) => Promise<{
    data: T;
    routes?: Readonly<Record<string, PreparedCrosswindRoute<R> | null>>;
  }>;
};

/**
 * Retrieve a committed Crosswind stylesheet manifest and verify its integrity before
 * committing a DVA publication revision.
 */
export function crosswindAssets<
  Event extends PublicationIdentity = PublicationIdentity,
>(
  read: (event: Event) => Promise<CrosswindManifest>,
  verify: (manifest: Readonly<CrosswindManifest>) => Promise<boolean>,
): (event: Event) => Promise<CrosswindAssets>;

/**
 * Fetch a Crosswind stylesheet and confirm its SHA-256 content hash matches `manifest.hash`.
 */
export function verifyCrosswindStylesheet(
  options?: VerifyCrosswindStylesheetOptions,
): (manifest: Pick<CrosswindManifest, "cssUrl" | "hash">) => Promise<boolean>;

/**
 * Build a `Publications` `prepare(event)` adapter that verifies Crosswind CSS assets via
 * `crosswindAssets()` before committing either a whole-site snapshot or sparse per-route pointers.
 */
export function prepareCrosswindPublication<T, R = T>(
  options: PrepareCrosswindPublicationOptions<T, R>,
): (event: DvaPublicationEvent) => Promise<PreparedCrosswindPublication<T, R>>;
