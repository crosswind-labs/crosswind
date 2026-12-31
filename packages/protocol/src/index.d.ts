export const COMPILER_FORMAT: "crosswind-compiler";
export const COMPILER_FORMATS: readonly ["crosswind-compiler"];
export type CompilerFormat = typeof COMPILER_FORMAT;
export function isCompilerFormat(format: unknown): format is CompilerFormat;

export interface Diagnostic {
  code: string;
  message: string;
  file?: string;
}

export interface CatalogEntry {
  candidates: string[];
  sources?: string[];
  assets?: string[];
  external?: string[];
  diagnostics?: Diagnostic[];
}

/** Older compiler inputs can omit the catalog's schema version. */
export interface CompilerCatalog {
  schema_version?: 1;
  entries: Record<string, CatalogEntry>;
  generator?: string;
  fingerprint?: string;
  sources?: Record<string, string>;
  capabilities?: string[];
}

export interface Catalog extends CompilerCatalog {
  schema_version: 1;
}
export function parseCatalog(value: unknown): Catalog;

/** Legacy and custom sources keep their document shape. */
export interface Snapshot {
  version: 1;
  site: string;
  siteId: string | number;
  contentRevision: string;
  pageRevision?: string;
  sourceSequence?: number;
  publishing: boolean;
  documents: unknown[];
}

export interface InventoryDocument {
  id: string;
  type: string;
  locale?: string;
  blocks: string[];
  variants?: Record<string, string[]>;
  candidates: string[];
}

export interface Inventory extends Snapshot {
  sourceSequence: number;
  documents: InventoryDocument[];
}
export function parseSnapshot(value: unknown): Snapshot;
export function parseInventory(value: unknown): Inventory;

export interface ContentEvent {
  version: 1;
  siteId: string | number;
  event: "content-changed";
}
export function parseContentEvent(value: unknown): ContentEvent;

export interface BlockReference {
  documentId: string | number | null;
  documentType: string;
  locale?: string;
  block: string;
}
export interface SelectionCoverage {
  mapped: (BlockReference & { entries: string[] })[];
  ignored: BlockReference[];
  unknown: BlockReference[];
}
export interface Selection {
  entries: string[];
  candidates?: string[];
  handled?: string[];
  ignored?: string[];
  coverage?: SelectionCoverage;
  diagnostics?: Diagnostic[];
}
export function parseSelection(
  value: unknown,
  catalog?: CompilerCatalog,
): Selection;

export interface CompilerInput {
  version: 1;
  format: CompilerFormat;
  site: string;
  release: string;
  runtime: string;
  css: string;
  catalog: CompilerCatalog;
  mappings?: Record<string, unknown>;
  baseEntries?: string[];
  baselineBytes?: number;
  baselineGzipBytes?: number;
  styleInputs?: "blocks-and-candidates-v1";
  compiler: {
    tailwind: "3.4.4" | "4.3.5";
    stylesheets?: Record<string, string>;
    plugins?: string[];
  };
}
export type CompilerPackage = CompilerInput;
export interface PreparedRelease {
  version: 1;
  format: "crosswind-managed-release";
  site: string;
  release: string;
  architecture: "portable";
  executable: string;
  assets?: Record<string, string>;
  styleInputs?: "blocks-and-candidates-v1";
  compiler: { tailwind: "3.4.4" | "4.3.5"; node: 24 };
  provenance: { lockfileSha256: string; source?: string };
}
export type CompilerArtifact = CompilerInput | PreparedRelease;
export function parseCompilerInput(value: unknown): CompilerInput;
export function parsePreparedRelease(value: unknown): PreparedRelease;
export function parseCompilerArtifact(value: unknown): CompilerArtifact;

export interface ManifestScope {
  site: string;
  release: string;
}
interface Stylesheet extends ManifestScope {
  version: 1;
  hash: string;
  cssUrl: string;
  bytes: number;
  gzipBytes?: number;
  brotliBytes?: number;
  contentRevision?: string;
}
export interface LocalManifest extends Stylesheet {
  mode?: "catalog";
  builtAt?: string;
  gzipBytes: number;
  [key: string]: unknown;
}
export type Manifest = LocalManifest;
export interface ManagedManifest extends Stylesheet {
  publication: number;
  generation: number;
  publishedAt: number;
  contentRevision: string;
}
export function parseLocalManifest(
  value: unknown,
  scope?: Partial<ManifestScope>,
): LocalManifest;
export function parseManagedManifest(
  value: unknown,
  scope?: Partial<ManifestScope>,
): ManagedManifest;

export interface DeliveryTarget extends ManifestScope {
  environment: string;
  generation: number;
}
interface Evidence extends DeliveryTarget {
  version: 1;
  observedAt: number;
  result: "verified" | "failed";
  code?: string;
}
export interface Receipt extends Evidence {
  receiver: string;
}
export interface RouteObservation extends Evidence {
  route: string;
  contentRevision: string;
  pageRevision?: string;
  hash: string;
}
export function parseReceipt(
  value: unknown,
  target?: DeliveryTarget & { receiver: string },
): Receipt;
export function parseRouteObservation(
  value: unknown,
  target?: DeliveryTarget & {
    route: string;
    contentRevision: string;
    pageRevision?: string;
    hash: string;
  },
): RouteObservation;
